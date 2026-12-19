// Low, mid, high, drum onset, sub-bass and vocal pitch, in source time.
export const SPECTRUM_HZ = 250;
export const SPECTRUM_STRIDE = 6;
// The sixth byte is zero where no pitch was found. Otherwise 1..255 spans
// these two frequencies on a logarithmic scale. Only the vocal stem has it.
export const PITCH_LOW = 75, PITCH_HIGH = 1000;
export const pitchByte = (hz: number) =>
  1 + Math.round(254 * Math.max(0, Math.min(1, Math.log(hz / PITCH_LOW) / Math.log(PITCH_HIGH / PITCH_LOW))));

// One biquad section. Sharper crossovers keep strong bass from driving
// the vocal response and leave the high band sensitive to cymbals.
export function biquad(type: 'low' | 'high', rate: number, hz: number, q = Math.SQRT1_2) {
  const k = Math.tan(Math.PI * hz / rate);
  const norm = 1 / (1 + k / q + k * k);
  const a = type === 'high' ? norm : k * k * norm, a1 = type === 'high' ? -2 * a : 2 * a;
  const b = 2 * (k * k - 1) * norm, c = (1 - k / q + k * k) * norm;
  let z1 = 0, z2 = 0;
  return (x: number) => {
    const y = a * x + z1;
    z1 = a1 * x - b * y + z2;
    z2 = a * x - c * y;
    return y;
  };
}

/** Band levels of a mono signal, one sample at a time. `read` empties the running sums. */
export function bandMeter(rate: number) {
  const sub1 = biquad('low', rate, 65, .541196), sub2 = biquad('low', rate, 65, 1.306563);
  const body = biquad('high', rate, 225), mids = biquad('low', rate, 2600);
  const air = biquad('high', rate, 2600);
  const low = 1 - Math.exp(-2 * Math.PI * 220 / rate);
  const sub = 1 - Math.exp(-2 * Math.PI * 125 / rate);
  let lo = 0, bass = 0, kick = 0;
  let a = 0, b = 0, c = 0, d = 0, e = 0;
  return {
    add(x: number) {
      lo += low * (x - lo);
      bass += low * (lo - bass);
      kick += sub * (bass - kick);
      a += bass * bass;
      b += mids(body(x)) ** 2;
      c += air(x) ** 2;
      d += kick * kick;
      e += sub2(sub1(x)) ** 2;
    },
    /** Energy since the last call: low, mid, high, kick range, sub-bass. */
    read(into: Float32Array) {
      into[0] = a; into[1] = b; into[2] = c; into[3] = d; into[4] = e;
      a = b = c = d = e = 0;
    },
  };
}

export function analyzeSpectrum(l: Float32Array, r: Float32Array, rate: number, drums: boolean, voice = false) {
  const hop = rate / SPECTRUM_HZ;
  const n = Math.ceil(l.length / hop);
  const result = new Uint8Array(SPECTRUM_STRIDE * n);
  const meter = bandMeter(rate), sums = new Float32Array(5);
  const kicks = drums ? kickTracker() : null;
  for (let j = 0, i = 0; j < n; j++) {
    const end = Math.min(l.length, Math.round((j + 1) * hop));
    for (; i < end; i++) meter.add((l[i] + r[i]) * 0.5);
    meter.read(sums);
    const base = j * SPECTRUM_STRIDE;
    for (let b = 0; b < 3; b++) result[base + b] = Math.min(255, Math.round(255 * Math.sqrt(sums[b] / hop)));
    result[base + 4] = Math.min(255, Math.round(255 * Math.sqrt(sums[4] / hop)));
    if (kicks) result[base + 3] = kicks(sums[3] / hop);
  }
  if (kicks) { addKnocks(result); dropClaps(result); }
  if (voice) tracePitch(l, r, rate, result);
  return result;
}

// Give the kicks only `knockTracker` finds the same onset the others have.
function addKnocks(drums: Uint8Array) {
  const knock = knockTracker(), n = drums.length / SPECTRUM_STRIDE, at = (j: number, b: number) => drums[j * SPECTRUM_STRIDE + b] ?? 0;
  const found: number[] = [];
  for (let j = 0, last = -1000; j < n; j++) {
    if (at(j, 3) >= 48 && at(j, 3) - (j ? at(j - 1, 3) : 0) > 22) last = j;
    if (knock(at(j, 0), at(j, 1)) && Math.abs(j - KNOCK_DELAY - last) > 20) found.push(j - KNOCK_DELAY);
  }
  for (const start of found) {
    let peak = 1;
    for (let j = start; j < start + 14; j++) peak = Math.max(peak, at(j, 0));
    // Full as it lands, then falling with its tail. It never climbs again, so
    // the bass around it can't pass for another kick.
    let level = 255 * Math.min(1, peak / 64);
    for (let j = start; j < Math.min(n, start + 65); j++) {
      const own = j * SPECTRUM_STRIDE + 3, age = j - start;
      // A kick that comes later starts its own.
      if (age > 20 && drums[own] - drums[own - SPECTRUM_STRIDE] > 22) break;
      if (age > 6) level = Math.min(level, 255 * Math.min(1, peak / 64) * Math.min(1, at(j, 0) / peak) ** .72 * Math.exp(-(age - 6) / 22));
      drums[own] = Math.max(age > 20 ? 0 : drums[own], Math.round(level));
    }
  }
}

// A clap or snare has some low end of its own, enough to look like a soft
// kick. In the 50 ms after it lands a kick is mostly low, and a clap is not.
function dropClaps(drums: Uint8Array) {
  const n = drums.length / SPECTRUM_STRIDE, at = (j: number, b: number) => drums[j * SPECTRUM_STRIDE + b] ?? 0;
  const found: { start: number; low: number; rest: number }[] = [];
  for (let j = 1, last = -1000; j < n; j++) {
    if (j - last <= 20 || at(j, 3) < 48 || at(j, 3) - at(j - 1, 3) <= 22) continue;
    last = j;
    let low = 0, rest = 0;
    for (let k = j + 2; k < j + 15; k++) { low += at(k, 0) / 13; rest += (at(k, 1) + at(k, 2)) / 13; }
    found.push({ start: j, low, rest });
  }
  const full = found.map(k => k.low).sort((a, b) => a - b)[Math.floor(found.length * .7)] ?? 0;
  found.forEach(({ start, low, rest }, i) => {
    if (low > .7 * rest && (low > .5 * full || low > 1.1 * rest)) return;
    const end = Math.min(n, start + 66, found[i + 1]?.start ?? n);
    for (let j = start; j < end; j++) drums[j * SPECTRUM_STRIDE + 3] = 0;
  });
}

/** Log2 of the pitch at `s`, or 0. Reads `size` + 1/PITCH_LOW seconds + 1 samples. `unlike` is scratch space. */
export function yin(x: Float32Array, s: number, size: number, fs: number, unlike: Float32Array) {
  const shortest = Math.floor(fs / PITCH_HIGH), longest = Math.ceil(fs / PITCH_LOW);
  let power = 0;
  for (let j = 0; j < size; j++) power += x[s + j] * x[s + j];
  if (power < size * .008 * .008) return 0;
  let sum = 0, best = 0, least = 1;
  for (let lag = 1; lag <= longest + 1; lag++) {
    let d = 0;
    for (let j = 0; j < size; j++) { const e = x[s + j] - x[s + j + lag]; d += e * e; }
    sum += d;
    unlike[lag] = sum ? d * lag / sum : 1;
  }
  // Take the first clear dip, not the deepest. Twice the period always
  // matches as well, and would read an octave low.
  for (let lag = shortest; lag <= longest; lag++) {
    if (unlike[lag] < .14) {
      while (lag < longest && unlike[lag + 1] < unlike[lag]) lag++;
      best = lag;
      break;
    }
    if (unlike[lag] < least) { least = unlike[lag]; best = lag; }
  }
  if (!best || unlike[best] > .3) return 0;
  const a = unlike[best - 1], b = unlike[best], c = unlike[best + 1];
  const bend = a - 2 * b + c;
  return Math.log2(fs / (best + (best > 1 && bend > 0 ? .5 * (a - c) / bend : 0)));
}

// The fundamental of a sung or spoken line, every 16 ms. This is the YIN
// difference function on an 8 kHz copy of the stem: for each candidate
// period, how unlike itself the signal is one period later. A clear dip
// means a pitch. Breath, consonants and silence have none.
function tracePitch(l: Float32Array, r: Float32Array, rate: number, out: Uint8Array) {
  const factor = Math.max(1, Math.round(rate / 8000)), fs = rate / factor;
  const lp1 = biquad('low', rate, 2400, .541196), lp2 = biquad('low', rate, 2400, 1.306563);
  const x = new Float32Array(Math.floor(l.length / factor));
  for (let i = 0; i < l.length; i++) {
    const y = lp2(lp1((l[i] + r[i]) * .5));
    if (i % factor === 0 && i / factor < x.length) x[i / factor] = y;
  }
  const size = Math.round(.032 * fs), hop = Math.round(.016 * fs);
  const longest = Math.ceil(fs / PITCH_LOW);
  const count = Math.max(0, Math.floor((x.length - size - longest) / hop));
  const pitch = new Float32Array(count);   // log2 Hz, or 0
  const unlike = new Float32Array(longest + 2);
  for (let f = 0; f < count; f++) {
    pitch[f] = yin(x, f * hop, size, fs, unlike);
  }
  // A single stray frame is a misread. Replace each frame with the median
  // of itself and its neighbours where at least two of the three agree
  // that there is a pitch.
  const frames = out.length / SPECTRUM_STRIDE;
  const steady = (f: number) => {
    const a = pitch[f - 1] ?? 0, b = pitch[f] ?? 0, c = pitch[f + 1] ?? 0;
    if ((a ? 1 : 0) + (b ? 1 : 0) + (c ? 1 : 0) < 2) return 0;
    if (!a) return b && c ? b : 0;
    if (!c) return b || 0;
    if (!b) return .5 * (a + c);
    return Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));
  };
  for (let j = 0; j < frames; j++) {
    const f = Math.round(((j + .5) / SPECTRUM_HZ * fs - size / 2) / hop);
    const value = f >= 0 && f < count ? steady(f) : 0;
    if (value) out[j * SPECTRUM_STRIDE + 5] = pitchByte(2 ** value);
  }
}

// Compare ~one bass cycle with its preceding bed. Follow the measured tail
// after the attack, bounding its duration so a sustained 808 releases too.
export function kickTracker() {
  const recent = new Float32Array(5);
  let bed = 0, peak = 0, strength = 0, age = 100, at = 0;
  return (energy: number) => {
    recent[at] = energy; at = (at + 1) % 5;
    const sum = recent[0] + recent[1] + recent[2] + recent[3] + recent[4];
    const rms = Math.sqrt(sum / 5);
    const rise = (rms - bed) / (0.052 + bed);
    if (age > 21 && rise > 0.72 && rms > 0.055) {
      age = 0;
      peak = strength = 0;
    }
    bed += (rms - bed) * (rms > bed ? 0.065 : 0.14);
    if (age < 7) {
      peak = Math.max(peak, rms);
      strength = Math.min(1, Math.max(strength, (rise - 0.4) * 0.68, peak * 4));
    }
    let level = 0;
    if (age < 65) {
      const tail = Math.min(1, rms / peak);
      level = Math.round(255 * strength * Math.pow(tail, 0.72) * Math.exp(-Math.max(0, age - 6) / 22));
    }
    age++;
    return level;
  };
}

// Under a rolling bass line there is no quiet before a kick for the rise above
// to stand out from. Its beater still does: a sharp knock in the mids, then
// the low end climbing over what the bass was doing. The climb takes a moment,
// so each kick is reported KNOCK_DELAY frames after it starts.
export const KNOCK_DELAY = 12;
/** Feed it the low and mid levels (0..255) of each frame. True when a kick started KNOCK_DELAY frames ago. */
export function knockTracker() {
  const SIZE = 64, lows = new Float32Array(SIZE), mids = new Float32Array(SIZE), D = KNOCK_DELAY;
  let n = 0, loudest = 20, last = -1000;
  const mean = (of: Float32Array, from: number, to: number) => {
    let sum = 0;
    for (let k = from; k <= to; k++) sum += of[(n - k + 2 * SIZE) % SIZE];
    return sum / (to - from + 1);
  };
  return (low: number, mid: number) => {
    n++;
    lows[n % SIZE] = low; mids[n % SIZE] = mid;
    const body = mean(lows, 0, 6);
    loudest = Math.max(loudest * .9994, body);
    if (n < 40 || n - D - last < 22) return false;
    const here = mids[(n - D + 2 * SIZE) % SIZE], knock = Math.max(here, mids[(n - D + 1) % SIZE]);
    if (knock < 2 * mean(mids, D + 2, D + 8) + 14 || here < .5 * knock) return false;
    if (body < 1.2 * mean(lows, D + 1, D + 14) || body < .6 * loudest) return false;
    last = n - D;
    return true;
  };
}

// Require a midrange attack as well as a noisy top end. This keeps hats
// from snapping the lane on every subdivision. A short peak hold preserves
// the attack at 30 fps, then the recorded decay governs a fast release.
export function traceClaps(drums: Uint8Array) {
  const hits = new Float32Array(drums.length / SPECTRUM_STRIDE), clap = clapTracker();
  for (let j = 0; j < hits.length; j++) hits[j] = clap(drums[j * SPECTRUM_STRIDE + 1], drums[j * SPECTRUM_STRIDE + 2]);
  return hits;
}

/** Feed it the mid and high levels (0..255) of each frame. */
export function clapTracker() {
  let bed = 0, peak = 0, strength = 0, age = 100;
  return (mid: number, high: number) => {
    const body = mid / 255, air = high / 255;
    const level = Math.sqrt(body * Math.min(body * 2, air * 2));
    const rise = (level - bed) / (0.035 + bed);
    if (age > 17 && rise > 0.85 && body > .045) {
      age = 0;
      peak = strength = 0;
    }
    bed += (level - bed) * .12;
    if (age < 5) {
      peak = Math.max(peak, level);
      strength = Math.max(strength, Math.min(1, rise * .72, peak * 6));
    }
    const hit = age < 6 ? strength : age < 29
      ? strength * Math.sqrt(Math.min(1, level / peak)) * Math.exp(-(age - 6) / 8) : 0;
    age++;
    return hit;
  };
}
