// Hears a build-up in a finished mix and says how far along it is, from 0 to 1.
// It needs no separate stems. What gives a riser away: the sound gets brighter
// and noisier over a few bars, something glides upward, and the low end is
// held back until the drop brings it in again.
import { fft, RATE } from './listen';

const SIZE = 2048, HOP = RATE / 20;
/** Measurements a second. Each one averages two looks at the spectrum. */
export const RISER_HZ = 10;
const hz = RATE / SIZE, at = (f: number) => Math.round(f / hz);
const BANDS = 120, FROM = 1200, OCTAVES = Math.log2(12000 / FROM);   // the range a glide is looked for in

export interface Sound {
  low: number;      // 30 to 150 Hz, dB
  high: number;     // 4 to 12 kHz, dB
  bright: number;   // spectral centroid, octaves
  noise: number;    // flatness from 4 to 12 kHz, 0..1
  lines: Float32Array;   // how far each narrow band stands out from its surroundings
}

/** Feed it interleaved stereo. It hands back a measurement ten times a second. */
export function riserEar() {
  const transform = fft(SIZE), window = Float32Array.from({ length: SIZE }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * (i + .5) / SIZE));
  const ring = new Float32Array(SIZE), re = new Float32Array(SIZE), im = new Float32Array(SIZE), power = new Float64Array(SIZE / 2);
  let n = 0, looks = 0;
  function look() {
    for (let i = 0; i < SIZE; i++) { re[i] = ring[(n + i) % SIZE] * window[i]; im[i] = 0; }
    transform(re, im);
    for (let k = 1; k < SIZE / 2; k++) power[k] += re[k] ** 2 + im[k] ** 2;
  }
  function measure(): Sound {
    const sum = (a: number, b: number) => { let v = 0; for (let k = at(a); k < at(b); k++) v += power[k]; return v; };
    const db = (v: number) => 10 * Math.log10(v + 1e-7);
    let weight = 0, centre = 0, logs = 0, flat = 0;
    // From 300 Hz, so that bass dropping out doesn't count as getting brighter.
    for (let k = at(300); k < at(12000); k++) { const a = Math.sqrt(power[k]); weight += a; centre += a * Math.log2(k * hz); }
    for (let k = at(4000); k < at(12000); k++) { logs += Math.log(power[k] + 1e-12); flat += power[k] + 1e-12; }
    const count = at(12000) - at(4000), level = new Float32Array(BANDS), lines = new Float32Array(BANDS);
    for (let b = 0; b < BANDS; b++) {
      const f = (FROM * 2 ** (b / BANDS * OCTAVES)) / hz, k = Math.floor(f), t = f - k;
      level[b] = Math.log(power[k] * (1 - t) + power[k + 1] * t + 1e-9);
    }
    for (let b = 0; b < BANDS; b++) {
      let around = 0, m = 0;
      for (let k = Math.max(0, b - 6); k <= Math.min(BANDS - 1, b + 6); k++) { around += level[k]; m++; }
      lines[b] = level[b] - around / m;
    }
    const sound = { low: db(sum(30, 150)), high: db(sum(4000, 12000)), bright: centre / (weight + 1e-9), noise: Math.exp(logs / count) / (flat / count), lines };
    power.fill(0);
    return sound;
  }
  return (x: Float32Array, from: number, frames: number, out: (s: Sound) => void) => {
    for (let i = 0; i < frames; i++) {
      ring[n % SIZE] = (x[from + 2 * i] + x[from + 2 * i + 1]) / 2;
      n++;
      if (n % HOP === 0) { look(); if (++looks % 2 === 0) out(measure()); }
    }
  };
}

const clamp = (v: number) => Math.max(0, Math.min(1, v));
/** Running sums over a song's measurements, so any stretch of it averages at once. */
function history() {
  const sums: Record<'low' | 'high' | 'bright' | 'noise', number[]> = { low: [0], high: [0], bright: [0], noise: [0] }, lines: Float32Array[] = [];
  const keys = ['low', 'high', 'bright', 'noise'] as const;
  return {
    lines, get length() { return lines.length; },
    add(s: Sound) { for (const k of keys) sums[k].push(sums[k][lines.length] + s[k]); lines.push(s.lines); },
    /** The average from one time to another, in measurements. */
    mean(key: typeof keys[number], from: number, to: number) {
      const b = Math.max(1, Math.min(lines.length, Math.round(to))), a = Math.max(0, Math.min(b - 1, Math.round(from)));
      return (sums[key][b] - sums[key][a]) / (b - a);
    },
  };
}
type History = ReturnType<typeof history>;

/** Whether the narrow lines in the sound sit higher than a bar ago: 0 no, 1 clearly. */
function glide(h: History, end: number, bar: number) {
  const half = Math.round(bar / 2), b = Math.round(end), a = Math.round(end - bar);
  if (a - half < 0) return 0;
  const now = new Float64Array(BANDS), then = new Float64Array(BANDS);
  for (let i = 0; i < half; i++) for (let k = 0; k < BANDS; k++) { now[k] += h.lines[b - 1 - i][k]; then[k] += h.lines[a - 1 - i][k]; }
  let p = 1e-9, q = 1e-9, up = 0, down = 0;
  for (let k = 0; k < BANDS; k++) { p += now[k] ** 2; q += then[k] ** 2; }
  for (let shift = 2; shift <= 12; shift++) {
    let u = 0, d = 0;
    for (let k = shift; k < BANDS; k++) { u += now[k] * then[k - shift]; d += now[k - shift] * then[k]; }
    up = Math.max(up, u); down = Math.max(down, d);
  }
  return clamp((up - down) / Math.sqrt(p * q) / .4);
}
/** How much brighter and noisier the last bar is than it was `bars` earlier: 0 not at all, 1 a lot. */
function climb(h: History, end: number, bar: number, bars: number) {
  const before = end - bars * bar;
  if (before - bar < 0) return 0;
  const gain = (key: 'high' | 'bright' | 'noise') => h.mean(key, end - bar, end) - h.mean(key, before - bar, before);
  return clamp(.5 * clamp(gain('bright') / .5) + .45 * clamp(gain('high') / 6) + .25 * clamp(gain('noise') / .25));
}

/**
 * Follows a build-up as it is heard, with no idea what comes next. `bar` is in
 * seconds. Call the result with each measurement; it returns the progress.
 */
export function riserTracker(bar = 1.8) {
  const h = history(), b = bar * RISER_HZ;
  let progress = 0, rising = 0, full = -70, gone = 0;
  return (s: Sound) => {
    h.add(s);
    const n = h.length, low = h.mean('low', n - b / 2, n), lately = h.mean('low', n - b, n);
    // The low end at full strength, remembered for about a minute.
    full = low > full ? full + (low - full) * .2 : full - .008;
    const missing = clamp((full - lately - 5) / 8);
    // The low end being filtered away while the top stays or grows.
    const tilt = (w: number) => n < (w + 1) * b ? 0 : clamp((h.mean('high', n - b, n) - h.mean('high', n - (w + 1) * b, n - w * b) - lately + h.mean('low', n - (w + 1) * b, n - w * b)) / 15);
    const up = Math.max(climb(h, n, b, 2), climb(h, n, b, 4), climb(h, n, b, 8)) + .25 * glide(h, n, b) + .8 * Math.max(tilt(2), tilt(4), tilt(8));
    rising = Math.max(clamp(up), rising - 1 / (2 * b));
    // The drop: the low end is back near full strength.
    gone = h.mean('low', n - b / 4, n) > full - 5 ? gone + 1 : 0;
    if (gone > b / 8) { progress -= progress / (b / 4); rising -= rising / (b / 2); }
    else {
      const push = missing * clamp((rising - .5) / .3);
      progress += push > .1 ? push / (3 * b) : -2 / (3 * b);
    }
    return progress = clamp(progress);
  };
}

export interface Build { from: number; drop: number }
/**
 * Finds the build-ups in a whole song. Knowing where the low end comes back
 * means each one can run from its first bar to exactly the drop. Times are in
 * seconds. Bars are counted from `first`.
 */
export function findBuilds(sounds: Sound[], bar = 1.8, first = 0, onGrid = true): Build[] {
  const h = history(), b = bar * RISER_HZ, found: Build[] = [];
  for (const s of sounds) h.add(s);
  const bars = Math.floor((h.length - first * RISER_HZ) / b), at = (n: number) => first * RISER_HZ + n * b;
  const lows = Array.from({ length: Math.max(0, bars) }, (_, n) => h.mean('low', at(n), at(n + 1)));
  const full = [...lows].sort((x, y) => x - y)[Math.floor(lows.length * .85)];
  let last = 0;
  for (let n = 4; n < bars - 1; n++) {
    // Off the grid the drop can land partway through the bar before.
    const after = Math.min(lows[n], lows[n + 1]), before = onGrid ? lows[n - 1] : Math.min(lows[n - 1], lows[n - 2]);
    if (after < full - 6 || after - before < 7) continue;
    // How long the low end was held back. A one bar fill is not a build-up.
    let held = 0;
    while (held < 16 && n - held - 1 >= last && (lows[n - held - 1] < after - 3 || (held > 0 && lows[n - held - 2] < after - 3))) held++;
    if (held < 3 || h.mean('low', at(n - Math.min(4, held)), at(n)) > after - 7) continue;
    // Risers last 4, 8 or 16 bars. Take the longest one that is already
    // climbing in its first half.
    // It can't reach back past the bass dropping out, if that was 8 bars ago or more.
    for (let k = 8; k < held; k++) if (lows[n - k - 1] - lows[n - k] > 10) { held = k; break; }
    let length = 0;
    for (const bars of [4, 8, 16]) {
      if (bars > held + 1 || n - bars < 0) continue;
      let up = 0;
      for (let end = n - bars + 2; end <= n - bars / 2 + 1; end += .5) up = Math.max(up, climb(h, at(end), b, 2), bars > 4 ? climb(h, at(end), b, 4) : 0);
      if (up > .4) length = bars;
    }
    if (!length) continue;
    let drop = at(n);
    // Without a beat grid, put the drop where the low end jumps the most.
    if (!onGrid) {
      let most = -Infinity;
      for (let t = Math.round(at(n) - b); t <= at(n) + b; t++) {
        const jump = h.mean('low', t, t + 5) - h.mean('low', t - 5, t);
        if (jump > most) { most = jump; drop = t; }
      }
    }
    found.push({ from: drop / RISER_HZ - length * bar, drop: drop / RISER_HZ });
    last = n;
  }
  return found;
}

/** Where a song with known build-ups is: how far into one, and how fresh the last drop is. */
export function riserAt(builds: Build[], time: number, bar: number) {
  let progress = 0, burst = 0;
  for (const { from, drop } of builds) {
    if (time >= from && time < drop) progress = (time - from) / (drop - from);
    else if (time >= drop) burst = Math.exp(-(time - drop) / bar);
  }
  return { progress, burst };
}
