// A beat grid found from the drums alone, for songs with no grid of their own
// and for live sound. Kicks and claps are folded onto one beat: at the right
// tempo most of them pile up in the same place, even when the pattern is
// syncopated. Claps keep the beat where bass notes off the beat pass for kicks.

export interface Grid { beat: number; first: number; sure: number }
/** Drum hits in time order: when (seconds), how strong, and which are claps (1) rather than kicks (0). */
export interface Hits { times: Float64Array; weights: Float32Array; clap: Uint8Array }

/** Kicks and claps put together in time order. */
export function hitsOf(kicks: [number, number][], claps: [number, number][]): Hits {
  const all = [...kicks.map(([t, w]) => [t, w, 0]), ...claps.map(([t, w]) => [t, w, 1])].sort((a, b) => a[0] - b[0]);
  return { times: Float64Array.from(all, a => a[0]), weights: Float32Array.from(all, a => a[1]), clap: Uint8Array.from(all, a => a[2]) };
}

const BINS = 32;
const fold = new Float32Array(BINS);

/** The share of the kick weight in the fullest eighth of the beat, and where it is. */
function fit(times: Float64Array, weights: Float32Array, beat: number, all: number) {
  fold.fill(0);
  // Measured from the last kick, so a tempo a hair off still puts the beat right near it.
  const from = times[times.length - 1];
  for (let i = 0; i < times.length; i++) fold[Math.floor(((times[i] - from) / beat % 1 + 1) % 1 * BINS) % BINS] += weights[i];
  let most = 0, at = 0;
  for (let b = 0; b < BINS; b++) {
    const near = fold[(b + BINS - 1) % BINS] + fold[b] + fold[(b + 1) % BINS] + .5 * (fold[(b + BINS - 2) % BINS] + fold[(b + 2) % BINS]);
    if (near > most) { most = near; at = b; }
  }
  return { sure: most / all, at: from + (at + .5) / BINS * beat };
}

/**
 * The grid of a run of drum hits. `bpm` is used when it is known: as it is when
 * `exact`, else as a close guess. Returns null when they keep no steady beat.
 */
export function gridOf({ times, weights, clap }: Hits, bpm = 0, exact = true): Grid | null {
  if (times.length < 12) return null;
  let all = 0;
  for (const w of weights) all += w;
  let beat = 0, best = 0;
  const pick = (b: number) => { const s = fit(times, weights, b, all).sure; if (s > best) { best = s; beat = b; } };
  if (bpm > 0) {
    // A tagged tempo is right to a hundredth, so it is kept as it is.
    if (exact) pick(60 / bpm);
    else for (let t = bpm * .997; t <= bpm * 1.003; t += bpm * .0002) pick(60 / t);
  } else {
    // A slower tempo wins a near tie: kicks on every beat fit half the beat as well.
    for (let t = 80; t <= 180; t += .05) { const s = fit(times, weights, 60 / t, all).sure; if (s > best * 1.08) { best = s; beat = 60 / t; } }
    const rough = 60 / beat;
    for (let t = rough - .05; t <= rough + .05; t += .005) pick(60 / t);
  }
  // Twice what kicks spread evenly over the beat would give, or 1.5 times with a tagged tempo.
  if (best < (bpm > 0 && exact ? 1.5 : 2) * 4 / BINS) return null;
  // Then the kicks near that place set it exactly.
  const rough = fit(times, weights, beat, all).at;
  let x = 0, y = 0;
  for (let i = 0; i < times.length; i++) {
    const off = ((times[i] - rough) / beat % 1 + 1.5) % 1 - .5;
    if (Math.abs(off) < .15) { x += weights[i] * Math.cos(2 * Math.PI * off); y += weights[i] * Math.sin(2 * Math.PI * off); }
  }
  const at = rough + Math.atan2(y, x) / (2 * Math.PI) * beat;
  // The bar starts on the beat with the most kicks, and the music most often
  // comes back in on it after a gap of two bars or more.
  const votes = [0, 0, 0, 0];
  for (let i = 0, last = -1e9; i < times.length; i++) {
    if (clap[i]) continue;
    const n = (times[i] - at) / beat, near = Math.round(n), gap = times[i] - last;
    last = times[i];
    if (Math.abs(n - near) > .12) continue;
    votes[((near % 4) + 4) % 4] += weights[i] * (gap > 8 * beat ? 4 : 1);
  }
  const down = votes.indexOf(Math.max(...votes));
  return { beat, first: at + down * beat, sure: best };
}
