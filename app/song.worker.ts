import { analyzeSpectrum, SPECTRUM_STRIDE as STRIDE } from '../src/spectrum';
import { dropSyllables, flattenWords } from './claps';
import { NOTE } from '../src/particle-lane';
import { riserEar, type Sound } from './riser';
import { pack, type Fresh, type Kicks } from './saved';
import { FAINTEST, HOP, listener, NEARBY, noteStrength, RATE, WAVE_PER_FRAME, WAVE_STEP } from './listen';

// Measures a whole song before it plays, so the lane can show what is coming.
// Run it on its own (tools/encode.mjs) and it measures without a page.
export type Job = { l: Float32Array; r: Float32Array; stem: string | null };
/** Listen for what build-ups are found from in a whole song. findBuilds does the rest. */
export type RiserJob = { l: Float32Array; r: Float32Array; rising: true };
/** Make the file that saves what was measured. */
export type PackJob = { fresh: Fresh; hash: string; old: ArrayBuffer | null; kicks?: Kicks | null };
export type Measured = { spectrum: Uint8Array; tune?: Uint8Array; rest?: Uint8Array; claps?: Float32Array; drumWave?: Int16Array };

/** The kick's own waveform, taken the way the editor takes it. */
function waveOf(l: Float32Array, r: Float32Array) {
  const out = new Int16Array(Math.ceil(l.length / WAVE_STEP)), cut = 1 - Math.exp(-2 * Math.PI * 190 / RATE);
  let low = 0, sub = 0;
  for (let b = 0, i = 0; b < out.length; b++) {
    let sum = 0;
    for (const end = Math.min(l.length, i + WAVE_STEP); i < end; i++) {
      low += cut * ((l[i] + r[i]) / 2 - low); sub += cut * (low - sub);
      sum += sub;
    }
    out[b] = Math.round(Math.max(-1, Math.min(1, sum / WAVE_STEP)) * 32767);
  }
  return out;
}

/** The highest value within `reach` to either side of each one. */
function highest(values: Float32Array, reach: number) {
  const out = new Float32Array(values.length), line: number[] = [];   // where the highest so far are, falling
  let first = 0;
  for (let j = 0; j < values.length + reach; j++) {
    if (j < values.length) {
      while (line.length > first && values[line[line.length - 1]] <= values[j]) line.pop();
      line.push(j);
    }
    if (j < reach) continue;
    while (line[first] < j - 2 * reach) first++;
    out[j - reach] = values[line[first]];
  }
  return out;
}

/** A finished mix has no stems. Listen to it the way the app listens to live sound. */
function wholeMix(l: Float32Array, r: Float32Array): Measured {
  const ear = listener(), frames = Math.floor(l.length / HOP), block = new Float32Array(HOP * 2);
  const at = (f: number) => {
    for (let i = 0; i < HOP; i++) { block[2 * i] = l[f * HOP + i]; block[2 * i + 1] = r[f * HOP + i]; }
    return ear.push(block, 0);
  };
  // Start with the loudest ten seconds, so the level is right from the first beat.
  const second = RATE / HOP, power = new Float32Array(Math.ceil(frames / second));
  for (let i = 0; i < frames * HOP; i += 7) power[Math.floor(i / RATE)] += l[i] ** 2 + r[i] ** 2;
  let top = 0, most = -1;
  for (let s = 0; s + 10 <= power.length; s++) {
    let sum = 0;
    for (let k = 0; k < 10; k++) sum += power[s + k];
    if (sum > most) { most = sum; top = s; }
  }
  for (let f = top * second, end = Math.min(frames, f + 10 * second); f < end; f++) at(f);

  const spectrum = new Uint8Array(frames * STRIDE), tune = new Uint8Array(frames * STRIDE), rest = new Uint8Array(frames * STRIDE);
  const claps = new Float32Array(frames), drumWave = new Int16Array(frames * WAVE_PER_FRAME);
  const tones = new Float32Array(frames), clear = new Float32Array(frames);
  let since = 1000;
  for (let f = 0; f < frames; f++) {
    const m = at(f), o = f * STRIDE;
    spectrum[o] = m.low; spectrum[o + 3] = m.kick; spectrum[o + 4] = m.sub;
    for (let k = Math.max(0, f - m.hit + 1); k < f; k++) spectrum[k * STRIDE + 3] = m.kick;
    rest[o + 1] = m.mid; rest[o + 2] = m.high;
    since = m.pitch ? 0 : since + 1;
    tune[o + 1] = m.voice * Math.max(0, 1 - since / 40); tune[o + 5] = m.pitch;
    claps[f] = m.clap; tones[f] = m.tones; clear[f] = m.clear;
    for (let k = 0; k < WAVE_PER_FRAME; k++) drumWave[f * WAVE_PER_FRAME + k] = Math.max(-1, Math.min(1, m.wave[k])) * 32767;
    if (f % 2500 === 0) self.postMessage(f / frames);
  }
  let loudest = 0;
  for (const v of tones) loudest = Math.max(loudest, v);
  const near = highest(tones, NEARBY);
  for (let f = 0; f < frames; f++) rest[f * STRIDE + NOTE] = Math.round(255 * noteStrength(tones[f], Math.max(near[f], FAINTEST * loudest), clear[f]));
  dropSyllables(claps, l, r);
  flattenWords(rest, STRIDE, 2, l, r);
  return { spectrum, tune, rest, claps, drumWave };
}

/** The `lines` are of no use to findBuilds, and there are many of them, so they are left out. */
function rising({ l, r }: RiserJob): Sound[] {
  const ear = riserEar(), sounds: Sound[] = [], block = new Float32Array(2 * RATE), none = new Float32Array(0);
  for (let at = 0; at < l.length; at += RATE) {
    const n = Math.min(RATE, l.length - at);
    for (let i = 0; i < n; i++) { block[2 * i] = l[at + i]; block[2 * i + 1] = r[at + i]; }
    ear(block, 0, n, s => sounds.push({ ...s, lines: none }));
  }
  return sounds;
}

self.onmessage = ({ data }: MessageEvent<Job | RiserJob | PackJob>) => {
  if ('rising' in data) { self.postMessage(rising(data)); return; }
  if ('fresh' in data) {
    pack(data.fresh, data.hash, data.old, data.kicks).then(file => self.postMessage(file, { transfer: [file] }), err => setTimeout(() => { throw err; }));
    return;
  }
  const { l, r, stem } = data;
  const done: Measured = stem === null ? wholeMix(l, r)
    : { spectrum: analyzeSpectrum(l, r, RATE, stem === 'drums', stem === 'vocals'), ...(stem === 'drums' ? { drumWave: waveOf(l, r) } : {}) };
  self.postMessage(done, { transfer: Object.values(done).map(a => a.buffer as ArrayBuffer) });
};
