import { fft, HOP, RATE } from './listen';

// In a finished mix the start of a syllable looks a lot like a clap: a sudden
// burst across the mids and highs. Two things set a clap apart. It is noise,
// where a voice has harmonics, and 80 ms later most of it is gone, where a
// syllable is still being sung. Only a song heard ahead of time can tell the
// second, so live sound keeps every clap.
const SIZE = 1024, LATER = .08, ON = .15, APART = 12;
const bin = (hz: number) => Math.round(hz * SIZE / RATE);
// The weights were fitted on 1,400 bursts from five songs, against their separated drums and voices.
const NOISE_MID = .92, NOISE_HIGH = 2.22, LASTS_MID = -.61, LASTS_HIGH = -.64, BASE = 2.26, NOT = -.6, SURELY = .2;

/** Turn down, in place, the claps that are more likely to be the start of a syllable. */
export function dropSyllables(claps: Float32Array, l: Float32Array, r: Float32Array) {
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
  const log = (x: number) => Math.log(x + 1e-3);
  let last = -APART, part = 1, before = 0;
  for (let f = 0; f < claps.length; f++) {
    const level = claps[f];
    if (level > ON && before <= ON && f - last > APART) {
      last = f;
      const now = hear(f * HOP), later = hear(f * HOP + LATER * RATE);
      const sure = NOISE_MID * log(now.mid.noise) + NOISE_HIGH * log(now.high.noise)
        + LASTS_MID * log(later.mid.power / now.mid.power) + LASTS_HIGH * log(later.high.power / now.high.power) + BASE;
      const x = Math.max(0, Math.min(1, (sure - NOT) / (SURELY - NOT)));
      part = x * x * (3 - 2 * x);
      // The first few frames rise to the threshold before it is passed.
      for (let k = f - 1; k >= 0 && claps[k] > 0 && f - k < 6; k--) claps[k] *= part;
    }
    before = level;
    claps[f] = level * part;
  }
}
