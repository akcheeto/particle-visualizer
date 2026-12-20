// An optional kick detector learned from music, for live sound. It is a small
// network (a few layers and a GRU, about 93k weights) that hears only what has
// already arrived and answers every 10 ms. Its weights are not part of this
// program: they are read from KickModel.bin next to it, if that file is there.
//
// KickModel.bin: the bytes "PVK1", a little-endian uint32 n, n bytes of JSON
// (sizes, the threshold and the order of the weights), then the weights as
// little-endian float32s in that order.
import { fft } from './listen';

export interface KickModel {
  rate: number; hop: number; size: number; mels: number; fmin: number; fmax: number;
  context: number; hidden: number; threshold: number; refractory: number; lateMs: number;
  weights: Record<string, Float32Array>;
}

interface Header {
  sample_rate: number; hop: number; n_fft: number; mels: number; fmin: number; fmax: number;
  context_frames: number; hidden: number; threshold: number; refractory_frames: number; latency_ms: number;
  tensors: [string, number[]][];
}

export function readKickModel(buffer: ArrayBuffer): KickModel {
  const view = new DataView(buffer);
  if (buffer.byteLength < 8 || new TextDecoder().decode(new Uint8Array(buffer, 0, 4)) !== 'PVK1') throw Error('Not a kick model');
  const n = view.getUint32(4, true), head: Header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, n)));
  let at = 8 + n;
  const weights: Record<string, Float32Array> = {};
  for (const [name, shape] of head.tensors) {
    const count = shape.reduce((a, b) => a * b, 1);
    if (at + 4 * count > buffer.byteLength) throw Error('Kick model is cut short');
    weights[name] = new Float32Array(count);
    for (let i = 0; i < count; i++) weights[name][i] = view.getFloat32(at + 4 * i, true);
    at += 4 * count;
  }
  return {
    rate: head.sample_rate, hop: head.hop, size: head.n_fft, mels: head.mels, fmin: head.fmin, fmax: head.fmax,
    context: head.context_frames, hidden: head.hidden, threshold: head.threshold, refractory: head.refractory_frames,
    lateMs: head.latency_ms, weights,
  };
}

/** Triangular mel filters, as the model was trained with (HTK mel scale, no normalising). */
export function melFilters(m: Pick<KickModel, 'rate' | 'size' | 'mels' | 'fmin' | 'fmax'>) {
  const toMel = (f: number) => 2595 * Math.log10(1 + f / 700), toHz = (x: number) => 700 * (10 ** (x / 2595) - 1);
  const lo = toMel(m.fmin), hi = toMel(m.fmax), bins = m.size / 2 + 1;
  const points = Array.from({ length: m.mels + 2 }, (_, i) => toHz(lo + (hi - lo) * i / (m.mels + 1)));
  return Array.from({ length: m.mels }, (_, i) => {
    const row = new Float32Array(bins), [a, c, b] = [points[i], points[i + 1], points[i + 2]];
    for (let k = 0; k < bins; k++) {
      const f = k * m.rate / m.size;
      row[k] = Math.max(0, Math.min((f - a) / (c - a), (b - f) / (b - c)));
    }
    return row;
  });
}

/** y = W x + b, W stored row by row. */
function dense(w: Float32Array, b: Float32Array, x: Float32Array, y: Float32Array, relu: boolean) {
  const cols = x.length;
  for (let r = 0; r < y.length; r++) {
    let sum = b[r];
    for (let c = 0, o = r * cols; c < cols; c++) sum += w[o + c] * x[c];
    y[r] = relu && sum < 0 ? 0 : sum;
  }
}
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** One step of the network: the last `context` mel frames in, the chance of a kick now out. */
export function kickNet(m: KickModel) {
  const W = m.weights, H = m.hidden, inputs = m.context * m.mels;
  const z = new Float32Array(inputs), a1 = new Float32Array(W['front.0.bias'].length), a = new Float32Array(W['front.2.bias'].length);
  const gi = new Float32Array(3 * H), gh = new Float32Array(3 * H), h = new Float32Array(H), both = new Float32Array(H + a.length), o = new Float32Array(1);
  return {
    reset() { h.fill(0); },
    /** `frames` holds `context` frames of `mels` values, oldest first. */
    step(frames: Float32Array) {
      for (let i = 0; i < inputs; i++) { const k = i % m.mels; z[i] = (frames[i] - W.mu[k]) / W.sd[k]; }
      dense(W['front.0.weight'], W['front.0.bias'], z, a1, true);
      dense(W['front.2.weight'], W['front.2.bias'], a1, a, true);
      dense(W['gru.weight_ih_l0'], W['gru.bias_ih_l0'], a, gi, false);
      dense(W['gru.weight_hh_l0'], W['gru.bias_hh_l0'], h, gh, false);
      // PyTorch's GRU: reset, update and new gates, in that order.
      for (let j = 0; j < H; j++) {
        const r = sigmoid(gi[j] + gh[j]), u = sigmoid(gi[H + j] + gh[H + j]);
        const n = Math.tanh(gi[2 * H + j] + r * gh[2 * H + j]);
        h[j] = (1 - u) * n + u * h[j];
      }
      both.set(h); both.set(a, H);
      dense(W['out.weight'], W['out.bias'], both, o, false);
      return sigmoid(o[0]);
    },
  };
}

/** Log mel frames from 16 kHz sound, one for every `hop` samples, each from the `size` samples just heard. */
export function melFrames(m: KickModel) {
  const filters = melFilters(m), transform = fft(m.size), bins = m.size / 2 + 1;
  const window = Float32Array.from({ length: m.size }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / (m.size - 1)));
  const heard = new Float32Array(m.size), re = new Float32Array(m.size), im = new Float32Array(m.size), power = new Float32Array(bins);
  let fresh = 0;
  return (x: number, frame: (mel: Float32Array) => void) => {
    heard.copyWithin(0, 1); heard[m.size - 1] = x;
    if (++fresh < m.hop) return;
    fresh = 0;
    for (let i = 0; i < m.size; i++) { re[i] = heard[i] * window[i]; im[i] = 0; }
    transform(re, im);
    for (let k = 0; k < bins; k++) power[k] = re[k] * re[k] + im[k] * im[k];
    const mel = new Float32Array(m.mels);
    for (let b = 0; b < m.mels; b++) {
      let sum = 0;
      const row = filters[b];
      for (let k = 0; k < bins; k++) sum += row[k] * power[k];
      mel[b] = Math.log1p(1000 * sum);
    }
    frame(mel);
  };
}

/**
 * Live kicks from 48 kHz mono. `add` takes one sample and says whether a kick
 * was just recognised; it was heard about `lateMs` before.
 */
export function neuralKicks(m: KickModel, inRate: number) {
  const ratio = inRate / m.rate;
  if (!Number.isInteger(ratio)) throw Error('The kick model needs a sample rate that divides ' + inRate);
  // Low-pass below the new Nyquist before keeping every `ratio`-th sample.
  const TAPS = 63, cut = .45 / ratio, taps = new Float32Array(TAPS), ring = new Float32Array(TAPS);
  for (let i = 0; i < TAPS; i++) {
    const t = i - (TAPS - 1) / 2, sinc = t ? Math.sin(2 * Math.PI * cut * t) / (Math.PI * t) : 2 * cut;
    taps[i] = sinc * (.42 - .5 * Math.cos(2 * Math.PI * i / (TAPS - 1)) + .08 * Math.cos(4 * Math.PI * i / (TAPS - 1)));
  }
  const sum = taps.reduce((a, b) => a + b, 0);
  for (let i = 0; i < TAPS; i++) taps[i] /= sum;
  const frames = melFrames(m), net = kickNet(m), history = new Float32Array(m.context * m.mels);
  let head = 0, count = 0, last = 0, since = 1e9, fired = false;
  const onFrame = (mel: Float32Array) => {
    history.copyWithin(0, m.mels); history.set(mel, (m.context - 1) * m.mels);
    const p = net.step(history);
    since++;
    if (p > m.threshold && last <= m.threshold && since >= m.refractory) { fired = true; since = 0; }
    last = p;
  };
  return {
    lateMs: m.lateMs,
    add(x: number) {
      ring[head] = x; head = (head + 1) % TAPS;
      fired = false;
      if (++count % ratio) return false;
      let y = 0;
      for (let i = 0; i < TAPS; i++) y += taps[i] * ring[(head + i) % TAPS];
      frames(y, onFrame);
      return fired;
    },
  };
}
