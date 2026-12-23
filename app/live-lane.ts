// The live counterpart of particle-lane.ts. It keeps the last half minute of
// measurements and lays them out as the strip the beads read, with the present
// at `playhead` and older sound to the left of it.
import { BALANCE, clamp, CRUSH, crushing, FADE, HIT_WINDOW, kickTiming, NOTE_LIGHT, pulse, release, shownLevel, smooth, stretchOf } from '../src/particle-lane';
import { SPECTRUM_HZ } from '../src/spectrum';
import { gridOf, hitsOf, type Grid } from './grid';
import { F, FAINTEST, NEARBY, noteStrength, PACK, WAVE_PER_FRAME } from './listen';

const CAP = 8192, MASK = CAP - 1;
const WAVE_HZ = SPECTRUM_HZ * WAVE_PER_FRAME;
const SILENT = .0004;
const NEAR_FADE = Math.exp(-1 / NEARBY), TOP_FADE = Math.exp(-1 / (60 * SPECTRUM_HZ));

export function liveLane() {
  const bands = [0, 1, 2, 3].map(() => new Float32Array(CAP));   // low, mid, high, sub
  const onset = new Float32Array(CAP), clap = new Float32Array(CAP), sung = new Float32Array(CAP), noted = new Float32Array(CAP);
  // The loudest notes of the last few seconds, and of the last minute or so.
  let near = 0, top = 0;
  const pitch = new Uint8Array(CAP), kickAt = new Int32Array(CAP).fill(-100000), usualGap = new Float32Array(CAP).fill(1e3);
  const gaps: number[] = [];
  const wave = new Float32Array(CAP * WAVE_PER_FRAME);
  let riser = 0;
  let count = 0, lastKick = -100000, quiet = 1e6, sincePitch = 1000;
  // How often each pitch has been heard lately. A note is placed by how it
  // ranks among them, so any singer or lead line uses the whole opening.
  const heard = new Float32Array(256), rank = new Float32Array(256);
  let notes = 0;
  // The beat, from the kicks of the last half minute. It is shown once the
  // same tempo is found twice in a row, and kept through a breakdown.
  const kicks: [number, number][] = [], claps: [number, number][] = [];
  let grid: Grid | null = null, guess = 0, lastLook = 0, lastClap = -1000;
  const bars = [0, 0, 0, 0];
  function lookForBeat() {
    const old = count / SPECTRUM_HZ - 30;
    while (kicks.length && kicks[0][0] < old) kicks.shift();
    while (claps.length && claps[0][0] < old) claps.shift();
    const hits = hitsOf(kicks, claps), found = gridOf(hits);
    // A beat already shown stays while it still fits nearly as well.
    const kept = grid && gridOf(hits, 60 / grid.beat, false);
    if (kept && kept.sure >= .8 * (found?.sure ?? 0)) {
      // Which beat starts the bar is a vote over the last minute or so, so the
      // bar lines don't hop from one look to the next.
      const moved = Math.round((kept.first - grid!.first) / kept.beat), say = ((moved % 4) + 4) % 4;
      for (let b = 0; b < 4; b++) bars[b] = .9 * bars[b] + (b === say ? kept.sure : 0);
      const pick = bars.indexOf(Math.max(...bars));
      bars.unshift(...bars.splice(pick));
      grid = { ...kept, first: kept.first + (pick - say) * kept.beat };
      return;
    }
    if (!found) return;
    if (Math.abs(found.beat - guess) < .002 * guess) { grid = found; bars.fill(0); }
    guess = found.beat;
  }

  function push(data: Float32Array) {
    for (let o = 0; o < data.length; o += PACK, count++) {
      const j = count & MASK;
      for (let b = 0; b < 4; b++) bands[b][j] = data[o + b];
      weigh(count, data[o + F.Gain]);
      onset[j] = data[o + F.Kick]; clap[j] = data[o + F.Clap];
      // A clap is counted at its peak, one frame on.
      const peak = clap[(count - 1) & MASK];
      if (count > 1 && peak > .3 && peak >= clap[(count - 2) & MASK] && peak > clap[j] && count - 1 - lastClap > 20) {
        lastClap = count - 1; claps.push([lastClap / SPECTRUM_HZ, peak]);
      }
      // A kick is announced a few frames after it starts. Put it where it was.
      const late = Math.min(count, data[o + F.Hit] - 1);
      if (late >= 0) {
        // A kick keeps the width it starts with. Going by the usual gap of the
        // last few, and not just the newest one, keeps neighbours alike too.
        gaps.push((count - late - lastKick) / SPECTRUM_HZ);
        if (gaps.length > 5) gaps.shift();
        lastKick = count - late;
        // Only clear kicks keep the beat, as for a song in the Crate.
        if (data[o + F.Kick] >= 48 && (!kicks.length || lastKick / SPECTRUM_HZ - kicks[kicks.length - 1][0] > .08)) kicks.push([lastKick / SPECTRUM_HZ, data[o + F.Kick] / 255]);
        usualGap[lastKick & MASK] = [...gaps].sort((a, b) => a - b)[gaps.length >> 1];
        for (let k = lastKick; k < count; k++) { kickAt[k & MASK] = lastKick; onset[k & MASK] = onset[j]; }
      }
      kickAt[j] = lastKick;
      const p = pitch[j] = data[o + F.Pitch];
      sincePitch = p ? 0 : sincePitch + 1;
      // Only a sound with a clear pitch opens the blue grains, with a moment's
      // grace for the consonants in between.
      const tune = data[o + F.Voice] / 255 * Math.max(0, 1 - sincePitch / 40);
      sung[j] = 1 - Math.exp(-tune * 9);
      // What comes next isn't known, so the loudest notes close by fade out of memory instead.
      const tones = data[o + F.Tones];
      near = Math.max(tones, near * NEAR_FADE); top = Math.max(tones, top * TOP_FADE);
      noted[j] = noteStrength(tones, Math.max(near, FAINTEST * top), data[o + F.Clear]);
      if (p) { heard[p]++; notes++; }
      quiet = data[o + F.Loud] < SILENT ? quiet + 1 : 0;
      riser = data[o + F.Riser];
      wave.set(data.subarray(o + F.Wave, o + PACK), j * WAVE_PER_FRAME);
      if (count % 64 === 0) ranks();
      if (count - lastLook >= SPECTRUM_HZ * 2) { lastLook = count; lookForBeat(); }
      // After five quiet seconds the next sound may be another song.
      if (quiet === 5 * SPECTRUM_HZ) { grid = null; guess = 0; kicks.length = claps.length = 0; }
    }
  }
  function ranks() {
    for (let p = 1, below = 0; p < 256; p++) {
      rank[p] = notes > 25 ? 2 * (below + .5 * heard[p]) / notes - 1 : 0;
      below += heard[p];
    }
    notes = 0;
    for (let p = 1; p < 256; p++) notes += heard[p] *= .994;   // forget over about 40 s
  }
  const place = (p: number) => {
    let sum = 0, n = 0;
    for (let k = Math.max(1, p - 4); k <= Math.min(255, p + 4); k++) { sum += rank[k]; n++; }
    return sum / n;
  };
  const has = (j: number) => j >= 0 && j < count && j > count - CAP + 8;
  // Loudness of a band at a frame, over a short trailing window.
  // Levels are read against the loud parts of the last eight bars or so, as
  // what comes next isn't known. Until enough has been heard, take the level
  // the listener evens every song out to.
  const LOUD = .206 * 255, RECENT = 16 * SPECTRUM_HZ;
  const loud = new Float32Array(CAP).fill(LOUD), bin = new Uint16Array(CAP), counts = new Uint32Array(1024);
  let local = 0;
  // Loudness is remembered as it arrived, before the automatic gain, which
  // swings widely in the first seconds. The bins are steps of a 48th of an octave.
  function weigh(j: number, gain: number) {
    const level = Math.hypot(...[0, 1, 2].map(b => bands[b][j & MASK] * BALANCE[b])) / Math.sqrt(3) / gain;
    counts[bin[j & MASK] = Math.max(0, Math.min(1023, Math.round(48 * Math.log2(level + 1e-9) + 640)))]++;
    if (j >= RECENT) counts[bin[(j - RECENT) & MASK]]--;
    if (j % 25 === 0) {
      let left = Math.min(j + 1, RECENT) * .05, v = 1023;
      while (v > 0 && (left -= counts[v]) >= 0) v--;
      local = 2 ** ((v - 640) / 48);
    }
    const trust = Math.min(1, j / (2 * SPECTRUM_HZ)), here = Math.max(.2 * LOUD, LOUD + (local * gain - LOUD) * trust);
    const before = j ? loud[(j - 1) & MASK] : LOUD;
    loud[j & MASK] = before + (here - before) * .03;
  }
  const now3 = new Float32Array(3), TRAIL = [4, 2, 2, 8];
  function level(band: number, at: number, samples: number) {
    let peak = 0;
    for (let j = Math.max(0, at - Math.max(TRAIL[band], samples)); j <= at; j++) peak = Math.max(peak, bands[band][j & MASK]);
    return shownLevel(peak * BALANCE[band] / loud[at & MASK]);
  }

  // How hard the kick that started at a frame lands, from its first 50 ms.
  const punch = (start: number) => {
    let peak = 0;
    for (let j = start; j < start + 12 && has(j); j++) peak = Math.max(peak, bands[0][j & MASK]);
    return shownLevel(1.3 * peak / loud[start & MASK]);
  };

  const hit = new Float32Array(3), resonance = new Float32Array(3), formation = new Float32Array(4), voiced = new Float32Array(2);
  const row = 2048 * 4, strip = new Uint8Array(row * 3);
  const STEP = 3, BED_FROM = 3, BED_SPAN = 13;

  /** Lay out the sound around `now`, in seconds since the first frame. */
  function read(now: number, span: number, playhead: number, holdMs: number, length: number, clapGain: number) {
    const step = span / 2046, center = Math.floor(now / step), here = 1 + Math.round(2046 * playhead);
    const samples = Math.ceil(step * SPECTRUM_HZ), hold = holdMs / 1000, head = Math.floor(now * SPECTRUM_HZ);
    strip.fill(0); hit.fill(0); formation.fill(0); voiced.fill(0); resonance.fill(0);
    let slam = 0, pitchAge = Infinity;
    const shown = .42 * Math.max(1, length / 1.6);
    for (let t = 0; t < 2048; t++) {
      const seconds = (center + t - here) * step, at = Math.floor(seconds * SPECTRUM_HZ), o = t * 4;
      if (seconds < 0) continue;
      const known = has(at) && at <= head;
      // Nothing has been heard beyond the playhead yet. Mirror what came just
      // before it there, so the lane carries on instead of going dark.
      const seen = at > head ? 2 * head - at : at;
      if (has(seen)) {
        for (let b = 0; b < 3; b++) strip[o + b] = Math.round(255 * Math.max(level(b, seen, samples), b === 1 ? NOTE_LIGHT * noted[seen & MASK] : 0));
        strip[row + o + 3] = Math.round(255 * level(3, seen, samples));
        strip[row * 2 + o] = Math.round(255 * sung[seen & MASK]);
      }
      if (known) strip[o + 3] = Math.round(onset[at & MASK]);
      // A stretched kick is drawn over more time than it takes to play, so its
      // waveform runs on ahead of the playhead into space no sound has reached.
      const from = known ? kickAt[at & MASK] : at > head && has(head) ? kickAt[head & MASK] : -1;
      if (from < 0) continue;
      const start = from / SPECTRUM_HZ, age = seconds - start;
      if (age < 0 || age >= shown) continue;
      const source = start + age / stretchOf(length, usualGap[from & MASK]), frame = Math.floor(source * SPECTRUM_HZ);
      if (!has(frame) || frame > head) continue;
      const pos = Math.max(0, source * WAVE_HZ - .5), i = Math.floor(pos), size = CAP * WAVE_PER_FRAME;
      const a = wave[i % size], b = i + 1 < count * WAVE_PER_FRAME ? wave[(i + 1) % size] : a;
      const gain = release(age, shown - .12, .12), weight = punch(from);
      const trace = Math.round(234 * Math.tanh((a + (b - a) * (pos - i)) * 3.1 * gain) * (.5 + .5 * weight));
      strip[row + o] = Math.max(0, trace); strip[row + o + 1] = Math.max(0, -trace);
      let peak = 0;
      for (let j = Math.max(0, frame - 4); j <= frame; j++) peak = Math.max(peak, bands[0][j & MASK]);
      strip[row + o + 2] = Math.round(255 * clamp(peak * gain / 55) * Math.sqrt(weight));
    }

    for (let j = 0; j / SPECTRUM_HZ <= hold + CRUSH + FADE; j++) {
      const at = head - j, elapsed = now - at / SPECTRUM_HZ;
      if (!has(at)) break;
      const drum = onset[at & MASK] / 255;
      if (at - kickAt[at & MASK] < 7) {
        const start = kickAt[at & MASK], gap = (start - (has(start - 1) ? kickAt[(start - 1) & MASK] : -1000)) / SPECTRUM_HZ, timing = kickTiming(hold, gap);
        const weight = .25 + .75 * punch(start);
        formation[0] = Math.max(formation[0], weight * clamp(drum * 2.2) * smooth(elapsed / timing.rise) * release(elapsed, timing.end, timing.fade));
        slam = Math.max(slam, weight * clamp(drum * 2.2) * crushing(elapsed, timing.crush));
      }
      const voice = sung[at & MASK], p = pitch[at & MASK];
      voiced[0] = Math.max(voiced[0], smooth((voice - .12) / .3) * release(elapsed, hold, .11));
      if (p && voice > .15 && elapsed < pitchAge) { pitchAge = elapsed; voiced[1] = place(p); }
      if (elapsed <= HIT_WINDOW) {
        const snap = clapGain * clap[at & MASK] * 1.24;
        hit[0] = Math.max(hit[0], clamp(drum * 1.22));
        hit[1] = Math.max(hit[1], clamp(.97 * snap)); hit[2] = Math.max(hit[2], clamp(.9 * snap));
      }
    }

    // Blue, purple and sub-bass answer a rise above the previous 150 ms.
    const recent = Math.ceil((hold + .11) * SPECTRUM_HZ / STEP) + 1;
    for (let band = 1; band < 4; band++) {
      const history = Array.from({ length: recent + BED_FROM + BED_SPAN }, (_, k) => {
        const at = head - k * STEP;
        return has(at) ? level(band, at, 0) : 0;
      });
      let bed = 0;
      for (let k = BED_FROM; k < BED_FROM + BED_SPAN; k++) bed += history[k];
      for (let k = 0; k < recent; k++) {
        const rise = history[k] - 1.1 * bed / BED_SPAN - .03;
        formation[band] = Math.max(formation[band], smooth(rise / .16) * release(k * STEP / SPECTRUM_HZ, hold, .11));
        bed += (history[k + BED_FROM + BED_SPAN] ?? 0) - history[k + BED_FROM];
      }
    }

    // The tune keeps its shape for as long as it sounds, not only as it starts.
    const note: number = has(head) ? noted[head & MASK] : 0;
    pulse(now3, (b, j) => has(head - j) ? level(b, head - j, 0) : 0);
    now3[1] = Math.max(now3[1], NOTE_LIGHT * note);
    formation[1] = Math.max(formation[1], .8 * smooth(now3[1] / .4));
    // So does a bass line.
    formation[3] = Math.max(formation[3], .95 * smooth(now3[0] / .3));
    const fraction = now / step - center, reach = Math.min(here, .32 / step);
    let total = 0;
    for (let i = 0; i + fraction < reach; i++) {
      const x = (i + fraction) / reach, weight = x * (1 - x);
      total += weight;
      for (let b = 0; b < 3; b++) resonance[b] += weight * strip[(here - i) * 4 + b];
    }
    if (total) for (let b = 0; b < 3; b++) resonance[b] /= 255 * total;
    const presence = quiet < SPECTRUM_HZ ? 1 : 0;
    return { strip, span, fraction, hit, resonance, presence, formation, voiced, note: note as number | null, slam, now: now3, origin: center - here, playhead };
  }

  return {
    push, read,
    /** Seconds of sound received. */
    /** How far along a build-up sounds, 0 to 1. */
    get riser() { return riser; },
    /** Where the beats fall, once the kicks keep a steady one. */
    get grid() { return grid; },
    get end() { return count / SPECTRUM_HZ; },
    /** Seconds since anything was audible. */
    get quiet() { return quiet / SPECTRUM_HZ; },
  };
}
