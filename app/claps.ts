import { fft, HOP, RATE, type Frame } from './listen';

// In a finished mix the start of a syllable looks a lot like a clap: a sudden
// burst across the mids and highs. Two things set a clap apart. It is noise,
// where a voice has harmonics, and 80 ms later most of it is gone, where a
// syllable is still being sung. Only a song heard ahead of time can tell the
// second. Live sound goes by the noise, and by whether the burst keeps time.
const SIZE = 1024, LATER = .08, ON = .15, APART = 12;
const bin = (hz: number) => Math.round(hz * SIZE / RATE);
// The weights were fitted on 1,400 bursts from five songs, against their separated drums and voices.

const log = (x: number) => Math.log(x + 1e-3);
/** 0 for a syllable, 1 for a drum, and in between when it is hard to tell. */
const sureness = (score: number) => { const x = Math.max(0, Math.min(1, (score + .6) / .8)); return x * x * (3 - 2 * x); };

/** Hears a moment of the song, and the same place `LATER`. */
function hearing(l: Float32Array, r: Float32Array) {
  const transform = fft(SIZE), window = Float32Array.from({ length: SIZE }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / SIZE));
  const re = new Float32Array(SIZE), im = new Float32Array(SIZE);
  /** The power between two bins, and how even it is: 1 for noise, near 0 for a few harmonics. */
  const range = (from: number, to: number) => {
    let sum = 0, logs = 0;
    for (let k = from; k <= to; k++) { const p = re[k] ** 2 + im[k] ** 2 + 1e-9; sum += p; logs += Math.log(p); }
    const n = to - from + 1;
    return { power: sum, noise: Math.exp(logs / n) / (sum / n) };
  };
  const hear = (at: number) => {
    for (let i = 0; i < SIZE; i++) { re[i] = ((l[at + i] ?? 0) + (r[at + i] ?? 0)) * .5 * window[i]; im[i] = 0; }
    transform(re, im);
    return { mid: range(bin(300), bin(2600)), high: range(bin(3000), bin(10000)) };
  };
  return (frame: number) => ({ now: hear(frame * HOP), later: hear(frame * HOP + LATER * RATE) });
}

/** Turn down, in place, the claps that are more likely to be the start of a syllable. */
export function dropSyllables(claps: Float32Array, l: Float32Array, r: Float32Array) {
  const hear = hearing(l, r);
  let last = -APART, part = 1, before = 0;
  for (let f = 0; f < claps.length; f++) {
    const level = claps[f];
    if (level > ON && before <= ON && f - last > APART) {
      last = f;
      const { now, later } = hear(f);
      part = sureness(.92 * log(now.mid.noise) + 2.22 * log(now.high.noise)
        - .61 * log(later.mid.power / now.mid.power) - .64 * log(later.high.power / now.high.power) + 2.26);
      // The first few frames rise to the threshold before it is passed.
      for (let k = f - 1; k >= 0 && claps[k] > 0 && f - k < 6; k--) claps[k] *= part;
    }
    before = level;
    claps[f] = level * part;
  }
}

/**
 * An S or a T is as bright as a hi-hat, so purple would light up with every
 * word. Flatten the bursts in the highs that come from a voice, in place, down
 * to what the highs were doing around them. `stride` and `at` say where the
 * levels sit in `levels`.
 */
export function flattenWords(levels: Uint8Array, stride: number, at: number, l: Float32Array, r: Float32Array) {
  const hear = hearing(l, r), n = Math.floor(levels.length / stride);
  const high = Float32Array.from({ length: n }, (_, f) => levels[f * stride + at]);
  // How far each frame stands out of what came just before it.
  const rise = new Float32Array(n);
  for (let f = 30; f < n; f++) { let bed = 0; for (let j = f - 25; j < f - 3; j++) bed += high[j] / 22; rise[f] = Math.max(0, high[f] - bed); }
  const top = (f: number) => { let most = 0; for (let j = Math.max(0, f - 2); j <= Math.min(n - 1, f + 2); j++) most = Math.max(most, rise[j]); return most; };
  /** How well the same burst comes back at a steady pace, three times before and three after. 1 is exactly. */
  const repeats = (f: number) => {
    const own = top(f) + 4;
    let best = 0;
    for (let pace = 75; pace <= 260; pace++) {
      let sum = 0;
      for (let k = -3; k <= 3; k++) if (k) { const other = (top(f + k * pace) + 4) / own; sum += Math.min(other, 1 / other); }
      best = Math.max(best, sum / 6);
    }
    return best;
  };
  let until = 0;
  for (let f = 30; f < n - 60; f++) {
    let bed = 0;
    for (let j = f - 25; j < f - 3; j++) bed += high[j] / 22;
    if (f - until <= 0 || high[f] < 1.5 * bed + 12 || high[f] < high[f + 1]) continue;
    // From halfway up to where it is back down, 300 ms at most.
    const half = (bed + high[f]) / 2, near = 1.15 * bed + 4;
    let start = f, end = f;
    while (start > f - 25 && high[start] > half) start--;
    while (end < f + 75 && end < n - 1 && high[end] > near) end++;
    until = Math.max(f + 15, end);
    const { now, later } = hear(start), drum = sureness(2.1 * log(now.high.noise) + 2.07 * log(now.mid.noise)
      - 1.53 * log(later.high.power / now.high.power) - .88 * log(now.high.power / now.mid.power) + 1.19);
    // An open hi-hat rings on like an S does, but it keeps time and words don't.
    const steady = Math.max(0, Math.min(1, (repeats(f) - .72) / .12)), part = Math.max(drum, steady);
    if (part === 1) continue;
    let from = start;
    while (from > start - 12 && from > 0 && high[from] > bed) from--;
    for (let j = from; j <= until; j++) if (high[j] > bed) levels[j * stride + at] = bed + (high[j] - bed) * part;
  }
}

/**
 * The same for live sound, which can't wait to hear how a burst ends. A burst
 * keeps its light if it sounds like noise and came four times before at a steady
 * pace. Gives the clap and the highs to show for a frame.
 */
export function wordGate() {
  const PAST = 1200, highs = new Float32Array(PAST), rises = new Float32Array(PAST);   // about 5 s
  let n = 0, part = 1, since = 1000, peak = 0, bed = 0;
  const back = (a: Float32Array, frames: number) => frames > n || frames >= PAST ? 0 : a[(n - frames) % PAST];
  const before = (frames: number) => Math.max(back(rises, frames - 2), back(rises, frames - 1), back(rises, frames), back(rises, frames + 1), back(rises, frames + 2));
  const steady = (rise: number) => {
    let best = 0;
    for (let pace = 75; pace <= 260; pace++) {
      let sum = 0;
      for (let k = 1; k <= 4; k++) { const other = (before(k * pace) + 4) / (rise + 4); sum += Math.min(other, 1 / other); }
      best = Math.max(best, sum / 4);
    }
    return best;
  };
  return ({ high, clap, grain }: Pick<Frame, 'high' | 'clap' | 'grain'>) => {
    let around = 0;
    for (let k = 4; k <= 25; k++) around += back(highs, k) / 22;
    const rise = Math.max(0, high - around);
    highs[n % PAST] = high; rises[n % PAST] = rise;
    since++;
    if (since > 15 && high > 1.5 * around + 12) { since = 0; peak = 0; bed = around; }
    // It is judged again while it still climbs, for up to 60 ms.
    if (since < 15 && high > peak) {
      peak = high;
      const g = grain();
      part = sureness(2.49 * log(g.high) + .81 * log(g.mid) - .32 * log(g.balance) + 5.02 * steady(Math.max(20, high - bed)) - 1.35);
    } else if (since >= 15 && high <= 1.15 * bed + 4 || since > 75) part += (1 - part) * .1;
    n++;
    return { clap: clap * part, high: high > bed && part < 1 ? bed + (high - bed) * part : high };
  };
}
