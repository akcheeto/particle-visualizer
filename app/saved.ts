// What the lane needs from a song, as a small file, so that a song is read and
// measured once and not every time it is shown.
//
// It is a .pvis file. Little-endian:
//   0  'PVS1'
//   4  u16 header length (32)        6  u16 frames per second (250)
//   8  u32 frames                    12 u32 song length in ms
//   16 8 bytes: start of the song's hash
//   24 u16 0                         26 u16 flags: 1 = the hash is of the song's sound
//                                       alone (songHash in mac/songs.swift)
//   28 u32 0
//   32 sections, each a 4-letter name, a u32 length, then that many bytes.
//
// The first section is VERS, not compressed: 8 bytes for each other section,
// its name, a u16 version and a u16 0. So the first few hundred bytes of a
// file say which parts of it are out of date, and only those are made again.
// These come next, all of them zlib-compressed:
//   MLOW MSUB MKIK MMID MHIG MTUN MPIT MNOT
//         a byte for each frame, as the change from the frame before
//   MCLP  a u16 for each frame, 0 to 65535, as the change from the frame before
//   MWAV  the kicks' waveform, only where the lane can draw it
//   MRIS  what build-ups are found from, ten times a second, as f32: all the
//         `low`s, then all the `high`s, `bright`s and `noise`s
// One more may be there, made by other means than listening to the finished song:
//   KICK  the kicks, as MKIK has them, but found in the drums alone. They take the
//         place of those in MKIK, if MWAV holds the waveform at every one of them.
// Other programs may add sections of their own. They are skipped here, and
// kept, with their versions, when the rest is made again.
import { NOTE, type Heard } from '../src/particle-lane';
import type { Sound } from './riser';
import { SPECTRUM_HZ, SPECTRUM_STRIDE as STRIDE } from '../src/spectrum';
import { WAVE_PER_FRAME } from './listen';

/**
 * The version of each section. Raise one whenever a song would be measured
 * differently there (listen.ts, song.worker.ts, riser.ts or this file). A file
 * with an older one is still shown, and that part of it is then made again. MWAV
 * follows the kicks in MKIK, so raise them together. A section laid out in
 * another way needs a new name instead.
 */
export const VERSIONS = { MLOW: 1, MSUB: 1, MKIK: 1, MMID: 1, MHIG: 3, MTUN: 1, MPIT: 1, MNOT: 1, MCLP: 2, MWAV: 1, MRIS: 1 };
type Name = keyof typeof VERSIONS;
const NAMES = Object.keys(VERSIONS) as Name[];

export interface Saved { heard: Heard; sounds: Sound[]; seconds: number }
/** What was measured this time: `heard` gives every section but MRIS, and `sounds` that one. */
export interface Fresh { heard?: Heard; sounds?: Sound[]; seconds: number }
/** Kicks found in the drums alone: a level for each frame, and the version of what found them. */
export interface Kicks { levels: Uint8Array<ArrayBuffer>; version: number }

const MAGIC = 0x31535650, HEADER = 32, AUDIO_HASH = 1;   // 'PVS1'
/** Where each section's bytes sit in what was heard. */
const LEVELS = [['MLOW', 'drums', 0], ['MSUB', 'drums', 4], ['MKIK', 'drums', 3], ['MMID', 'other', 1], ['MHIG', 'other', 2],
  ['MTUN', 'vocals', 1], ['MPIT', 'vocals', 5], ['MNOT', 'other', NOTE]] as const;
const RISING = ['low', 'high', 'bright', 'noise'] as const;
/** The longest a kick's waveform is drawn at any slider setting, in frames: .42 s stretched by no less than .75. */
const LONGEST = Math.ceil(.57 * SPECTRUM_HZ);
/** Kept to 12 bits. The lane draws it in 8. */
const COARSE = 16;

async function through(bytes: Uint8Array<ArrayBuffer>, by: CompressionStream | DecompressionStream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(by)).arrayBuffer());
}
/** 16-bit numbers as all their high bytes, then all their low ones, which packs smaller. */
function split(values: ArrayLike<number>) {
  const n = values.length, out = new Uint8Array(2 * n);
  for (let i = 0; i < n; i++) { out[i] = values[i] >> 8; out[n + i] = values[i]; }
  return out;
}
const joined = (bytes: Uint8Array, i: number, n: number) => bytes[i] << 8 | bytes[n + i];

/** A level for each frame, as the change from the frame before, and back. */
function changes(levels: Uint8Array) {
  const out = new Uint8Array(levels.length);
  for (let j = 0, before = 0; j < levels.length; j++) { out[j] = levels[j] - before; before = levels[j]; }
  return out;
}
function summed(from: Uint8Array<ArrayBuffer>) {
  for (let j = 1; j < from.length; j++) from[j] += from[j - 1];
  return from;
}
/** The levels at just this many frames. Sounds split from a song can come out a frame or two longer or shorter. */
function fitted(levels: Uint8Array<ArrayBuffer>, frames: number) {
  const out = new Uint8Array(frames);
  out.set(levels.subarray(0, frames));
  return out;
}

/** Where the kicks start, as particle-lane.ts finds them. */
function starts(levels: Uint8Array) {
  const from: number[] = [];
  for (let j = 0, last = -1000; j < levels.length; j++) {
    if (j - last > 20 && levels[j] >= 48 && levels[j] - (levels[j - 1] ?? 0) > 22) from.push(last = j);
  }
  return from;
}
/** Where the lane reads a kick's waveform: from each kick to the next one, or as far as it is ever drawn. */
function stretches(from: number[], frames: number) {
  return from.map((start, k) => {
    const first = Math.max(0, start - 1);   // a sample to either side, to draw between
    return { first, count: Math.min(from[k + 1] ?? frames, start + LONGEST, frames - 1) + 1 - first };
  });
}
function packWave(kicks: number[], wave: Int16Array, frames: number) {
  const parts = stretches(kicks, frames), bends: number[] = [];
  for (const { first, count } of parts) {
    // What is left after carrying on in a straight line from the two before.
    for (let k = first * WAVE_PER_FRAME, end = k + count * WAVE_PER_FRAME, a = 0, b = 0; k < end; k++) {
      const v = Math.min(2047, Math.round((wave[k] ?? 0) / COARSE)), left = v - 2 * b + a;
      bends.push(left << 1 ^ left >> 31);
      a = b; b = v;
    }
  }
  const body = split(bends), out = new Uint8Array(4 + 8 * parts.length + body.length), at = new DataView(out.buffer);
  at.setUint32(0, parts.length, true);
  parts.forEach(({ first, count }, k) => { at.setUint32(4 + 8 * k, first, true); at.setUint32(8 + 8 * k, count, true); });
  out.set(body, 4 + 8 * parts.length);
  return out;
}
function unpackWave(bytes: Uint8Array, frames: number) {
  const wave = new Int16Array(frames * WAVE_PER_FRAME), at = new DataView(bytes.buffer, bytes.byteOffset), parts = at.getUint32(0, true);
  const body = bytes.subarray(4 + 8 * parts), n = body.length / 2;
  for (let k = 0, i = 0; k < parts; k++) {
    let to = at.getUint32(4 + 8 * k, true) * WAVE_PER_FRAME;
    for (let end = to + at.getUint32(8 + 8 * k, true) * WAVE_PER_FRAME, a = 0, b = 0; to < end; to++) {
      const u = joined(body, i++, n), v = (u >>> 1 ^ -(u & 1)) + 2 * b - a;
      wave[to] = v * COARSE;
      a = b; b = v;
    }
  }
  return wave;
}
/** Whether a saved waveform holds the start of every one of these kicks, and what the lane draws after it. */
function holds(bytes: Uint8Array, kicks: number[], frames: number) {
  const at = new DataView(bytes.buffer, bytes.byteOffset), there = new Uint8Array(frames);
  for (let k = 0, parts = at.getUint32(0, true); k < parts; k++) {
    const first = at.getUint32(4 + 8 * k, true);
    there.fill(1, first, first + at.getUint32(8 + 8 * k, true));
  }
  return stretches(kicks, frames).every(({ first, count }) => !there.subarray(first, first + count).includes(0));
}

interface Section { version: number; body: Uint8Array<ArrayBuffer> }
/** The sections of a file, still compressed. Null if it isn't one. */
function open(data: ArrayBuffer) {
  if (data.byteLength < HEADER) return null;
  const at = new DataView(data), found = new Map<string, Section>(), name = (p: number) => String.fromCharCode(...new Uint8Array(data, p, 4));
  if (at.getUint32(0, true) !== MAGIC || at.getUint16(6, true) !== SPECTRUM_HZ) return null;
  const versions = new Map<string, number>();
  for (let p = at.getUint16(4, true); p + 8 <= data.byteLength;) {
    const size = at.getUint32(p + 4, true), from = p + 8;
    if (from + size > data.byteLength) return null;   // cut short
    if (name(p) === 'VERS') for (let v = from; v < from + size; v += 8) versions.set(name(v), at.getUint16(v + 4, true));
    else found.set(name(p), { version: versions.get(name(p)) ?? 0, body: new Uint8Array(data, from, size) });
    p = from + size;
  }
  return { frames: at.getUint32(8, true), seconds: at.getUint32(12, true) / 1000, sections: found };
}

/** Which sections of a file have to be made again: all of them when there is no file, or none that can be read. Newer ones than this program makes are left as they are. */
export function outdated(file: ArrayBuffer | null): Name[] {
  const had = file && open(file);
  return NAMES.filter(name => (had?.sections.get(name)?.version ?? 0) < VERSIONS[name]);
}

/** The kicks a file has that were found in the drums alone. Null if it has none. */
export async function kicksIn(file: ArrayBuffer): Promise<Kicks | null> {
  const found = open(file)?.sections.get('KICK');
  return found ? { levels: summed(await through(found.body, new DecompressionStream('deflate'))), version: found.version } : null;
}

/**
 * Makes the file. `hash` is the song's hash, in hex. What wasn't measured this
 * time is taken over from `old`. `kicks` are new ones for KICK, and need `heard`,
 * because the waveform is saved around them too.
 */
export async function pack({ heard, sounds, seconds }: Fresh, hash: string, old: ArrayBuffer | null = null, kicks: Kicks | null = null) {
  const again = outdated(old), made: [string, number, Uint8Array<ArrayBuffer>][] = [];
  const add = async (name: Name, bytes: () => Uint8Array<ArrayBuffer>) => {
    if (again.includes(name) || kicks && name === 'MWAV') made.push([name, VERSIONS[name], await through(bytes(), new CompressionStream('deflate'))]);
  };
  if (heard) {
    const { spectrum, claps, drumWave } = heard, frames = spectrum.drums.length / STRIDE;
    for (const [name, stem, channel] of LEVELS) await add(name, () => {
      const from = spectrum[stem];
      return changes(Uint8Array.from({ length: frames }, (_, j) => from[j * STRIDE + channel]));
    });
    await add('MCLP', () => {
      const snaps = Uint16Array.from({ length: frames }, (_, j) => Math.round(Math.max(0, Math.min(1, claps?.[j] ?? 0)) * 65535));
      return split(snaps.map((v, j) => v - (snaps[j - 1] ?? 0)));
    });
    // Both sets of kicks: each file shows one, and the other is what it falls back to.
    const found = kicks ?? (old && await kicksIn(old)), own = Uint8Array.from({ length: frames }, (_, j) => spectrum.drums[j * STRIDE + 3]);
    const all = new Set([...starts(own), ...found ? starts(fitted(found.levels, frames)) : []]);
    await add('MWAV', () => packWave([...all].sort((a, b) => a - b), drumWave, frames));
    if (kicks) made.push(['KICK', kicks.version, await through(changes(kicks.levels), new CompressionStream('deflate'))]);
  }
  if (sounds) await add('MRIS', () => new Uint8Array(Float32Array.from(RISING.flatMap(key => sounds.map(s => s[key]))).buffer));
  const had = old && open(old);
  for (const [name, { version, body }] of had?.sections ?? []) if (!made.some(([n]) => n === name)) made.push([name, version, body]);

  const letters = (to: DataView, p: number, name: string) => { for (let i = 0; i < 4; i++) to.setUint8(p + i, name.charCodeAt(i)); };
  const versions = new DataView(new ArrayBuffer(8 * made.length));
  made.forEach(([name, version], k) => { letters(versions, 8 * k, name); versions.setUint16(8 * k + 4, version, true); });
  const all: [string, Uint8Array][] = [['VERS', new Uint8Array(versions.buffer)], ...made.map(([name, , body]): [string, Uint8Array] => [name, body])];
  const out = new Uint8Array(HEADER + all.reduce((sum, [, body]) => sum + 8 + body.length, 0)), at = new DataView(out.buffer);
  if (had) out.set(new Uint8Array(old, 0, HEADER));
  at.setUint32(0, MAGIC, true); at.setUint16(4, HEADER, true); at.setUint16(6, SPECTRUM_HZ, true);
  if (heard) at.setUint32(8, heard.spectrum.drums.length / STRIDE, true);
  at.setUint32(12, Math.round(seconds * 1000), true);
  for (let i = 0; i < 8; i++) out[16 + i] = parseInt(hash.slice(2 * i, 2 * i + 2), 16) || 0;
  at.setUint16(26, AUDIO_HASH, true);
  let to = HEADER;
  for (const [name, body] of all) {
    letters(at, to, name);
    at.setUint32(to + 4, body.length, true);
    out.set(body, to + 8);
    to += 8 + body.length;
  }
  return out.buffer;
}

/** Reads the file back, whatever its versions. Null if it isn't one, is damaged, or lacks a section. */
export async function unpack(data: ArrayBuffer): Promise<Saved | null> {
  try {
    const file = open(data);
    if (!file || !(file.seconds > 0)) return null;
    const { frames, seconds, sections } = file, found = {} as Record<Name, Uint8Array<ArrayBuffer>>;
    // A file from before notes were measured is shown without them.
    const there = NAMES.filter(name => sections.has(name));
    if (NAMES.some(name => name !== 'MNOT' && !sections.has(name))) return null;
    await Promise.all(there.map(async name => { found[name] = await through(sections.get(name)!.body, new DecompressionStream('deflate')); }));

    const spectrum = { drums: new Uint8Array(frames * STRIDE), bass: new Uint8Array(0), vocals: new Uint8Array(frames * STRIDE), other: new Uint8Array(frames * STRIDE) };
    for (const [name, stem, channel] of LEVELS) {
      if (!there.includes(name)) continue;
      const from = summed(found[name]), to = spectrum[stem];
      if (from.length !== frames) return null;
      for (let j = 0; j < frames; j++) to[j * STRIDE + channel] = from[j];
    }
    const kicks = await kicksIn(data), levels = kicks && fitted(kicks.levels, frames);
    if (levels && holds(found.MWAV, starts(levels), frames)) for (let j = 0; j < frames; j++) spectrum.drums[j * STRIDE + 3] = levels[j];
    const claps = new Float32Array(frames);
    for (let j = 0, v = 0; j < frames; j++) claps[j] = (v = v + joined(found.MCLP, j, frames) & 65535) / 65535;
    const rising = new Float32Array(found.MRIS.buffer), n = rising.length / RISING.length, none = new Float32Array(0);
    const sounds = Array.from({ length: n }, (_, i): Sound => ({ low: rising[i], high: rising[n + i], bright: rising[2 * n + i], noise: rising[3 * n + i], lines: none }));
    return { heard: { spectrum, claps, drumWave: unpackWave(found.MWAV, frames) }, sounds, seconds };
  } catch { return null; }
}
