import { F, HOP, listener, PACK } from './listen';
import { readKickModel } from './neural-kick';
import { riserEar, riserTracker } from './riser';

const ear = listener();

// Reads the sound as it arrives and hands the page measurements, never audio.
// The page sends the address to listen to, and the bytes of a kick model (or
// null for none) whenever Neural kicks is switched.
self.onmessage = async ({ data }: MessageEvent<string | { model: ArrayBuffer | null }>) => {
  if (typeof data !== 'string') {
    try { ear.useModel(data.model ? readKickModel(data.model) : null); } catch (err) { ear.useModel(null); console.warn(err); }
    return;
  }
  const url = data;
  try {
    const response = await fetch(url);
    if (!response.ok) throw Error(await response.text());
    const build = riserEar(), track = riserTracker();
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
        const m = ear.push(samples, f * HOP * 2);
        out.set([m.low, m.mid, m.high, m.sub, m.kick, m.hit, m.clap, m.voice, m.pitch, m.loud, m.gain], f * PACK);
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
