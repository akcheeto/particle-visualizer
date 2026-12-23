// Turns a live stereo mix into the same measurements the visualizer takes from
// separated stems. Everything looks only at sound that has already arrived.
import { bandMeter, biquad, clapTracker, pitchByte, yin, PITCH_LOW, SPECTRUM_HZ } from '../src/spectrum';
import { smooth } from '../src/particle-lane';

export const RATE = 48000;
export const HOP = RATE / SPECTRUM_HZ;         // samples per frame
export const WAVE_STEP = 24, WAVE_PER_FRAME = HOP / WAVE_STEP;
const SIZE = 1024, BINS = 220;                 // up to 10 kHz
const SURE = 6;                                // frames it takes to tell a kick from a clap
const PAST = 21;                               // frames of history for what is steady
const hz = (bin: number) => bin * RATE / SIZE;

/** Where each measurement sits in what the worker sends for one frame. */
export const F = { Low: 0, Mid: 1, High: 2, Sub: 3, Kick: 4, Hit: 5, Clap: 6, Voice: 7, Pitch: 8, Loud: 9, Gain: 10, Riser: 11, Tones: 12, Clear: 13, Wave: 14 } as const;
export const PACK = F.Wave + WAVE_PER_FRAME;

/** One 4 ms frame. Levels are 0..255, `mid` without its drum hits, `clap` 0..1, `pitch` a pitch byte or 0. */
export interface Frame {
  low: number; mid: number; high: number; sub: number;
  kick: number;    // strength of the current kick, falling as it rings out
  hit: number;     // a kick started this many frames ago, plus one, or 0
  clap: number;
  voice: number;   // mid level of whatever is carrying the tune
  pitch: number;
  tones: number;   // level of the clear notes in the mids, whatever plays them
  clear: number;   // how much of the mids they are, 0..1
  wave: Float32Array;   // low-passed waveform, WAVE_PER_FRAME samples
  loud: number;    // level before automatic gain, 0..1
  gain: number;    // the automatic gain
  grain: () => Grain;
}

/** The last 21 ms: how much like noise the mids and highs are, 1 for noise and near 0 for a few harmonics, and the highs' power against the mids'. */
export interface Grain { mid: number; high: number; balance: number }

export function fft(SIZE: number) {
  const cos = new Float32Array(SIZE / 2), sin = new Float32Array(SIZE / 2), flip = new Uint16Array(SIZE);
  for (let i = 0; i < SIZE / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / SIZE); sin[i] = -Math.sin(2 * Math.PI * i / SIZE); }
  const bits = Math.log2(SIZE);
  for (let i = 0; i < SIZE; i++) { let r = 0; for (let b = 0; b < bits; b++) if (i >> b & 1) r |= 1 << (bits - 1 - b); flip[i] = r; }
  return (re: Float32Array, im: Float32Array) => {
    for (let i = 0; i < SIZE; i++) { const j = flip[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let half = 1; half < SIZE; half *= 2) {
      const step = SIZE / (2 * half);
      for (let i = 0; i < SIZE; i += 2 * half) for (let j = i, k = 0; j < i + half; j++, k += step) {
        const a = re[j + half] * cos[k] - im[j + half] * sin[k], b = re[j + half] * sin[k] + im[j + half] * cos[k];
        re[j + half] = re[j] - a; im[j + half] = im[j] - b;
        re[j] += a; im[j] += b;
      }
    }
  };
}

// A kick in a finished mix sits on top of a bass line. What gives it away is a
// steep climb out of the gap just before it. Follow the size of the low end
// with the swings of its own cycles taken out, then measure that climb against
// the loudest low end of the last second or so.
function punchTracker() {
  const cut1 = biquad('low', RATE, 110, .541196), cut2 = biquad('low', RATE, 110, 1.306563);
  const rumble = biquad('high', RATE, 30), turn = RATE / (2 * Math.PI * 58);
  const FROM = 2, TO = 14, recent = new Float32Array(TO + 1);
  // In hardcore and other fast music the tail of each kick runs into the next
  // one, so the climb is small. The beat itself is very regular there. Follow
  // it, and where a kick is due a smaller climb will do.
  const LONG = 1500, climbs = new Float32Array(LONG), FAST = 55, SLOW = 130;
  let n = 0, period = 0, phase = 0, locked = false;
  // The last 8 s of would-be hits and how hard each climbed, and how many a
  // beat makes a bass line.
  const BUSY = 2000, BUSY_RATE = 1.75, STEADY = .85, REPEAT = .6, SAME = .8, BINS = 24;
  const triggers = new Float64Array(128).fill(-1e9), climbed = new Float32Array(128);
  const pull = new Float32Array(BINS), seen = new Float32Array(BINS), beatsIn = new Map<number, number>();
  let nTriggers = 0;
  /**
   * False for a would-be kick between the beats of a four to the floor under a
   * rolling bass line. There, for the last 8 s, more than one came a beat, and
   * nearly all of them at places in the beat that most beats repeat, one of
   * them in nearly every beat.
   * The kick is the place where they climb the hardest.
   */
  function onTheBeat() {
    pull.fill(0); seen.fill(0); beatsIn.clear();
    let lately = 0;
    for (let k = 0; k < triggers.length; k++) if (triggers[k] > n - BUSY) {
      const beat = triggers[k] / period, bin = Math.floor(beat % 1 * BINS) % BINS, whole = Math.floor(beat);
      lately++;
      pull[bin] += climbed[k];
      // Which 24ths of the beat each beat had one in, as bits.
      beatsIn.set(whole, (beatsIn.get(whole) ?? 0) | 1 << bin);
    }
    const beats = beatsIn.size;
    if (beats < 8 || lately <= BUSY_RATE * beats) return true;
    // How many beats have one at each place, give or take a bin.
    for (const bits of beatsIn.values()) for (let b = 0; b < BINS; b++) {
      const near = 1 << b | 1 << (b + 1) % BINS | 1 << (b + BINS - 1) % BINS;
      if (bits & near) seen[b]++;
    }
    let steady = 0, most = -1, at = 0;
    for (let k = 0; k < triggers.length; k++) if (triggers[k] > n - BUSY && seen[Math.floor(triggers[k] / period % 1 * BINS) % BINS] >= REPEAT * beats) steady++;
    if (steady < SAME * lately) return true;
    for (let b = 0; b < BINS; b++) {
      const sum = seen[b] >= STEADY * beats ? pull[(b + BINS - 1) % BINS] + pull[b] + pull[(b + 1) % BINS] : -1;
      if (sum > most) { most = sum; at = b; }
    }
    const bin = Math.floor(n / period % 1 * BINS) % BINS, off = Math.abs(bin - at);
    return Math.min(off, BINS - off) <= 2;
  }
  function beat() {
    const from = Math.max(0, n - LONG), size = n - from;
    if (size < 500) return;
    let mean = 0, all = 0;
    for (let i = from; i < n; i++) mean += climbs[i % LONG] / size;
    for (let i = from; i < n; i++) all += (climbs[i % LONG] - mean) ** 2;
    const match = (lag: number) => {
      let sum = 0;
      for (let i = from + lag; i < n; i++) sum += (climbs[i % LONG] - mean) * (climbs[(i - lag) % LONG] - mean);
      return sum / (all + 1e-9) * size / (size - lag);
    };
    let best = 0, lag = 0;
    for (let k = FAST; k <= SLOW; k++) { const m = match(k); if (m > best) { best = m; lag = k; } }
    locked = best > .4;
    if (!locked) return;
    // Four beats on the same peak gives the length of one to a quarter frame.
    let far = 0;
    for (let k = 4 * lag - 4; k <= 4 * lag + 4; k++) { const m = match(k); if (m > far) { far = m; period = k / 4; } }
    let most = -1;
    for (let p = 0; p < period; p++) {
      let sum = 0;
      for (let t = n - 1 - p; t >= from; t -= period) sum += climbs[Math.round(t) % LONG];
      if (sum > most) { most = sum; phase = n - 1 - p; }
    }
  }
  const due = () => {
    const off = (n - phase) / period;
    return Math.abs(off - Math.round(off)) * period <= 6;
  };
  // Distorted kicks, zaags and industrial kicks punch in the low mids as much
  // as in the lows: follow a burst there too.
  const grit1 = biquad('high', RATE, 100), grit2 = biquad('low', RATE, 400), gritPast = new Float32Array(TO + 1);
  // A kick starts with a click. A bass note doesn't.
  const click1 = biquad('high', RATE, 2500), clickPast = new Float32Array(TO + 1);
  const NEED = .6, BOOM = .4, SOON = 40, STEP = .22, RATIO = 1.7, GRIT = .5, GRIT_LOW = .15, GAP = 11, FLOOR = .6, CLICK = .15, LEVEL = .35;
  let song = 0, fell = 0, clickEnergy = 0, clickLoud = 0, last = 0, energy = 0, gritEnergy = 0, at = 0, loudest = 0, gritLoud = 0, age = 1000, peak = 0, strength = 0, kicks = 0;
  return {
    add(x: number) {
      const y = cut2(cut1(rumble(x))), slope = (y - last) * turn, g = grit2(grit1(x));
      last = y;
      energy += y * y + slope * slope;
      gritEnergy += g * g;
      const c = click1(x); clickEnergy += c * c;
    },
    read() {
      const now = Math.sqrt(energy / (2 * HOP)), grit = Math.sqrt(gritEnergy / HOP);
      const click = Math.sqrt(clickEnergy / HOP);
      energy = gritEnergy = clickEnergy = 0;
      clickPast[at] = click;
      recent[at] = now; gritPast[at] = grit;
      let dip = Infinity, gritDip = Infinity;
      for (let k = FROM; k <= TO; k++) dip = Math.min(dip, recent[(at + TO + 1 - k) % (TO + 1)]);
      for (let k = FROM; k <= 6; k++) gritDip = Math.min(gritDip, gritPast[(at + TO + 1 - k) % (TO + 1)]);
      let clickDip = Infinity;
      for (let k = FROM; k <= 6; k++) clickDip = Math.min(clickDip, clickPast[(at + TO + 1 - k) % (TO + 1)]);
      at = (at + 1) % (TO + 1);
      clickLoud = Math.max(click, clickLoud * .9985);
      loudest = Math.max(now, loudest * .9985);
      // The low end of the loudest part of the last half minute. Build-ups and
      // intros sit far under it, and the new cues stay quiet there.
      song = Math.max(now, song * .99987);
      gritLoud = Math.max(grit, gritLoud * .9985);
      const rise = (now - dip) / (loudest + .01);
      // Against the dip just before it rather than the loudest bass: where
      // each kick's tail runs into the next, the low end only climbs a little.
      const ratio = now / (dip + .05 * loudest + 1e-4), burst = (grit - gritDip) / (gritLoud + .01);
      age++;
      climbs[n % LONG] = Math.max(0, rise);
      n++;
      if (n % 50 === 0) beat();
      const clicked = (click - clickDip) / (clickLoud + .001) > CLICK;
      const strong = now > LEVEL * song;
      const sure = rise > NEED, step = strong && rise > STEP && ratio > RATIO && clicked, punch = strong && rise > GRIT_LOW && burst > GRIT && clicked;
      const onBeat = locked && due() && rise > .2;
      // An 808 boom has no click, and after a boom its tail is still ringing,
      // so it climbs less. A big, sudden doubling of the low end is one anyway.
      const boom = strong && rise > BOOM && ratio > 2;
      // A hi-hat roll over a wobbling bass clicks and climbs a little many
      // times a beat. Soon after a kick, a clicked climb must be a clear one.
      const clear = age > SOON || ratio > 2;
      // Rolls come as fast as 16ths at 170 BPM, so a clear new hit may follow
      // the last one after 45 ms. A weaker one waits the usual 100 ms.
      const heard = now > .03 && (age > 25 ? sure || (step && clear) || punch || onBeat || boom : age > GAP && strong && fell < .55 * peak && now > 1.8 * fell && ratio > 2 && (sure || step || punch));
      // A rolling bass line climbs out of every sidechain dip, two or three
      // times a beat, and each climb looks like a kick. Where nearly every beat
      // of the last 8 s has one at the same place, and more come between, it
      // is a bass line over a four to the floor: take only the one on the beat,
      // so each kick keeps its place and its width.
      // A climb is counted once, as it starts.
      if (heard && n - triggers[(nTriggers + triggers.length - 1) % triggers.length] > GAP) { climbed[nTriggers % triggers.length] = rise; triggers[nTriggers++ % triggers.length] = n; }
      const hit = heard && (!(period > 0) || onTheBeat());
      // Within a kick the low end keeps climbing. The next hit of a roll comes
      // only after it has fallen back.
      fell = age > 2 ? Math.min(fell, now) : now;
      if (hit) { age = 0; peak = strength = 0; fell = now; }
      // Each kick is as big as it is loud next to the song's loudest kicks,
      // and never so small that it doesn't read.
      if (age < 7) { peak = Math.max(peak, now); strength = Math.max(FLOOR, Math.min(1, peak / (kicks * .9 + .01))); }
      if (age === 6) kicks = Math.max(peak, kicks * .97);
      const level = age < 65 ? 255 * strength * Math.min(1, now / peak) ** .72 * Math.exp(-Math.max(0, age - 6) / 22) : 0;
      return { hit, level, weight: Math.min(1, now / (loudest + .01)) };
    },
  };
}

/**
 * How strongly notes sound, 0 to 1. `most` is the loudest they get close by, so
 * a quiet intro counts as much as a loud lead, and `clear` keeps drums out.
 */
export const noteStrength = (tones: number, most: number, clear: number) => smooth((clear - .01) / .12) * Math.min(1, 1.3 * tones / (most + 1e-9));
/** How far to either side `most` looks, in frames, and the least it can be as a part of the song's loudest notes. */
export const NEARBY = 2 * SPECTRUM_HZ, FAINTEST = .02;

// Notes are what lasts in the mids and stands out from the pitches around it.
// Drums, noise and distortion last too short or are spread too evenly. It takes
// `size` samples to tell neighbouring notes apart.
function noteTracker(rate: number, seconds: number) {
  const size = 512, from = Math.round(200 * size / rate), bins = Math.round(2700 * size / rate) - from + 1, LAST = 15, AROUND = 8;
  const transform = fft(size), window = Float32Array.from({ length: size }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * (i + .5) / size));
  const re = new Float32Array(size), im = new Float32Array(size), held = new Float32Array(bins);
  const past = Array.from({ length: LAST }, () => new Float32Array(bins)), sorted = new Float32Array(Math.max(LAST, 2 * AROUND + 1));
  const up = 1 - Math.exp(-seconds / .045), down = 1 - Math.exp(-seconds / .195);
  const now = { tones: 0, clear: 0 };
  let head = 0, filled = 0;
  const middle = (n: number, value: (i: number) => number) => {
    for (let i = 0; i < n; i++) {
      const v = value(i);
      let j = i; while (j > 0 && sorted[j - 1] > v) { sorted[j] = sorted[j - 1]; j--; }
      sorted[j] = v;
    }
    return sorted[n >> 1];
  };
  /** `x` holds the last `size` samples. */
  const read = (x: Float32Array) => {
    for (let i = 0; i < size; i++) { re[i] = x[i] * window[i]; im[i] = 0; }
    transform(re, im);
    let all = 0, lasting = 0, notes = 0;
    for (let k = 0; k < bins; k++) { const v = past[head][k] = Math.hypot(re[k + from], im[k + from]); all += v * v; }
    head = (head + 1) % LAST; filled = Math.min(LAST, filled + 1);
    for (let k = 0; k < bins; k++) { held[k] = middle(filled, i => past[i][k]); lasting += held[k] ** 2; }
    for (let k = 0; k < bins; k++) {
      const first = Math.max(0, k - AROUND), near = middle(Math.min(bins, k + AROUND + 1) - first, i => held[first + i]);
      notes += Math.max(0, held[k] - 1.6 * near) ** 2;
    }
    const tones = 255 * Math.sqrt(notes) / size, clear = notes / (Math.max(all, lasting) + 1e-9);
    now.tones += (tones - now.tones) * (tones > now.tones ? up : down);
    now.clear += (clear - now.clear) * (clear > now.clear ? up : down);
  };
  return { size, now, read };
}

export function listener() {
  const meter = bandMeter(RATE), sums = new Float32Array(5);
  const punch = punchTracker(), claps = clapTracker();
  // A clap also climbs out of a gap, but little of it is low. Hold each kick
  // back for a few frames to see which it is.
  let sinceHit = 1000, body = 0, snap = 0, real = false, lowPeak = 0, lowLoud = 1;
  const transform = fft(SIZE);
  const window = Float32Array.from({ length: SIZE }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * (i + .5) / SIZE));
  const left = new Float32Array(SIZE), right = new Float32Array(SIZE);
  const re = new Float32Array(SIZE), im = new Float32Array(SIZE);
  const total = new Float32Array(BINS), steady = new Float32Array(BINS), centred = new Float32Array(BINS);
  const past = Array.from({ length: PAST }, () => new Float32Array(BINS));
  const sorted = new Float32Array(PAST);
  let head = 0, filled = 0, frame = 0;

  // The voice range, low enough in rate for the pitch search to be cheap.
  const slow = RATE / 6, pitchSize = Math.round(.032 * slow), pitchSpan = pitchSize + Math.ceil(slow / PITCH_LOW) + 2;
  const lp1 = biquad('low', RATE, 2400, .541196), lp2 = biquad('low', RATE, 2400, 1.306563);
  const hp1 = biquad('high', RATE, 170, .541196), hp2 = biquad('high', RATE, 170, 1.306563);
  const tune = new Float32Array(pitchSpan), unlike = new Float32Array(Math.ceil(slow / PITCH_LOW) + 2);
  const EVERY = 3, notes = noteTracker(slow, EVERY * HOP / RATE), long = new Float32Array(notes.size);
  let tick = 0, pitches = [0, 0, 0], pitch = 0;

  const loCut = 1 - Math.exp(-2 * Math.PI * 190 / RATE);
  let low = 0, wave = 0;
  let gain = 1, average = 0, loudest = .05, heard = 0;

  function push(x: Float32Array, at: number): Frame {
    // `x` is interleaved stereo. One frame of it starts at `at`.
    left.copyWithin(0, HOP); right.copyWithin(0, HOP);
    tune.copyWithin(0, HOP / 6); long.copyWithin(0, HOP / 6);
    let energy = 0;
    for (let i = 0; i < HOP; i++) { const a = x[at + 2 * i], b = x[at + 2 * i + 1]; energy += (a + b) ** 2 / 4; }
    const loud = Math.sqrt(energy / HOP);
    level(loud);
    const shape = new Float32Array(WAVE_PER_FRAME);
    for (let i = 0; i < HOP; i++) {
      const a = x[at + 2 * i] * gain, b = x[at + 2 * i + 1] * gain, mono = (a + b) * .5;
      left[SIZE - HOP + i] = a; right[SIZE - HOP + i] = b;
      meter.add(mono); punch.add(mono);
      low += loCut * (mono - low); wave += loCut * (low - wave);
      shape[Math.floor(i / WAVE_STEP)] += wave / WAVE_STEP;
      const y = hp2(hp1(lp2(lp1(mono))));
      if (tick++ % 6 === 0) tune[pitchSpan - HOP / 6 + Math.floor(i / 6)] = y;
    }
    long.set(tune.subarray(pitchSpan - HOP / 6), notes.size - HOP / 6);
    if (frame % EVERY === 0) notes.read(long);
    meter.read(sums);
    const bands = [0, 1, 2, 4].map(b => Math.min(255, 255 * Math.sqrt(sums[b] / HOP)));
    const share = split(), kick = punch.read();
    if (frame % 4 === 0) {
      pitches = [pitches[1], pitches[2], yin(tune, 0, pitchSize, slow, unlike)];
      const [p, q, r] = pitches;
      pitch = p && q && r ? Math.max(Math.min(p, q), Math.min(Math.max(p, q), r)) : q && r ? q : 0;
    }
    let hit = 0;
    lowLoud = Math.max(bands[0], lowLoud * .9985);
    if (kick.hit) { sinceHit = body = snap = lowPeak = 0; real = false; }
    else if (++sinceHit <= SURE) {
      lowPeak = Math.max(lowPeak, bands[0]);
      body += bands[0]; snap += bands[1] * share.hitMid + bands[2] * share.hitHigh;
      // A clap has next to no low end. A distorted kick has plenty, however much mid it carries.
      if (sinceHit === SURE && (body > snap || body > .45 * snap && lowPeak > .5 * lowLoud)) { real = true; hit = SURE + 1; }
    }
    frame++;
    return {
      // The mids are the tune. Drum hits in that range count as claps instead.
      low: bands[0], mid: bands[1] * share.steady, high: bands[2], sub: bands[3],
      kick: real ? kick.level : 0, hit,
      clap: claps(bands[1] * share.hitMid, bands[2] * share.hitHigh),
      voice: bands[1] * share.voice, pitch: pitch ? pitchByte(2 ** pitch) : 0,
      tones: notes.now.tones, clear: notes.now.clear,
      wave: shape, loud, gain, grain,
    };
  }

  // Hold the gain to the loudest passage of the last minute or so. A turned
  // down Spotify then looks like a loud one, and a breakdown still looks
  // quieter than a drop. The first few seconds settle faster.
  function level(loud: number) {
    const dt = 1 / SPECTRUM_HZ;
    if (loud < .0004) return;
    heard += dt;
    average += (loud - average) * dt / .4;
    loudest = average > loudest ? average : loudest + (average - loudest) * dt / Math.min(60, .5 + heard);
    gain += (Math.min(60, .2 / Math.max(.002, loudest)) - gain) * dt / .25;
  }

  // How much of the mid and high bands is a hit, and how much of the mid band
  // is a voice: steady from frame to frame, and in the middle of the stereo.
  function split() {
    for (let i = 0; i < SIZE; i++) { re[i] = left[i] * window[i]; im[i] = right[i] * window[i]; }
    transform(re, im);
    const now = past[head];
    for (let k = 1; k < BINS; k++) {
      const a = re[k], b = im[k], c = re[SIZE - k], d = im[SIZE - k];
      const l = Math.hypot(a + c, b - d) / 2, r = Math.hypot(b + d, c - a) / 2;
      const m = Math.hypot(a + c + b + d, b - d + c - a) / 4, s = Math.hypot(a + c - b - d, b - d - c + a) / 4;
      now[k] = total[k] = Math.sqrt((l * l + r * r) / 2);
      centred[k] = Math.max(0, 1 - 1.6 * s / (m + 1e-9));
    }
    filled = Math.min(PAST, filled + 1);
    let mid = 0, hitMid = 0, high = 0, hitHigh = 0, voice = 0;
    for (let k = 1; k < BINS; k++) {
      for (let n = 0; n < filled; n++) {
        const v = past[(head + PAST - n) % PAST][k];
        let j = n; while (j > 0 && sorted[j - 1] > v) { sorted[j] = sorted[j - 1]; j--; }
        sorted[j] = v;
      }
      steady[k] = sorted[filled >> 1];
      const f = hz(k), t2 = total[k] ** 2;
      const burst = Math.max(0, total[k] - steady[k]) ** 2, hit = burst / (burst + steady[k] ** 2 + 1e-12);
      if (f >= 225 && f <= 2600) { mid += t2; hitMid += t2 * hit; }
      else if (f > 2600) { high += t2; hitHigh += t2 * hit; }
      if (f >= 225 && f <= 2600) voice += t2 * (1 - hit) * centred[k];
    }
    head = (head + 1) % PAST;
    return { hitMid: Math.sqrt(hitMid / (mid + 1e-12)), hitHigh: Math.sqrt(hitHigh / (high + 1e-12)), voice: Math.sqrt(voice / (mid + 1e-12)),
      steady: Math.sqrt(Math.max(0, 1 - hitMid / (mid + 1e-12))) };
  }

  /** Read from the last spectrum, so ask before the next frame is pushed. */
  function grain(): Grain {
    const range = (from: number, to: number) => {
      let sum = 0, logs = 0, n = 0;
      for (let k = Math.round(from * SIZE / RATE); k < Math.min(BINS, to * SIZE / RATE + 1); k++) { const p = total[k] ** 2 + 1e-12; sum += p; logs += Math.log(p); n++; }
      return { power: sum, noise: Math.exp(logs / n) / (sum / n) };
    };
    const mid = range(300, 2600), high = range(3000, 10000);
    return { mid: mid.noise, high: high.noise, balance: high.power / mid.power };
  }

  return { push, get gain() { return gain; } };
}
