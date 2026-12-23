import { F, HOP, listener, PACK } from './listen';
import { wordGate } from './claps';
import { riserEar, riserTracker } from './riser';

// Reads the sound as it arrives and hands the page measurements, never audio.
self.onmessage = async ({ data: url }: MessageEvent<string>) => {
  try {
    const response = await fetch(url);
    if (!response.ok) throw Error(await response.text());
    const ear = listener(), gate = wordGate(), build = riserEar(), track = riserTracker();
    let riser = 0;
    const reader = response.body!.getReader();
    const block = HOP * 8;   // bytes in one frame of stereo floats
    let left = new Uint8Array(0);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw Error('The sound source closed.');
      const bytes = new Uint8Array(left.length + value.length);
      bytes.set(left); bytes.set(value, left.length);
      const frames = Math.floor(bytes.length / block);
      left = bytes.slice(frames * block);
      if (!frames) continue;
      const samples = new Float32Array(bytes.buffer, 0, frames * HOP * 2), out = new Float32Array(frames * PACK);
      for (let f = 0; f < frames; f++) {
        const m = ear.push(samples, f * HOP * 2), { high, clap } = gate(m);
        out.set([m.low, m.mid, high, m.sub, m.kick, m.hit, clap, m.voice, m.pitch, m.loud, m.gain], f * PACK);
        out[f * PACK + F.Tones] = m.tones; out[f * PACK + F.Clear] = m.clear;
        build(samples, f * HOP * 2, HOP, sound => { riser = track(sound); });
        out[f * PACK + F.Riser] = riser;
        out.set(m.wave, (f + 1) * PACK - m.wave.length);
      }
      self.postMessage(out, { transfer: [out.buffer] });
    }
  } catch (err) {
    self.postMessage(err instanceof Error ? err.message : String(err));
  }
};
