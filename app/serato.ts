// The beatgrid Serato stores inside a song file, read straight from its bytes.
// MP3 files keep it in an ID3 GEOB frame; M4A files keep it base64 encoded in
// a com.serato.dj freeform atom. Nothing is written back.

/** A constant beatgrid: the time of one downbeat and the length of a beat, in seconds. */
export interface StoredGrid { first: number; beat: number; bpm: number }

const ascii = (s: string) => Uint8Array.from(s, c => c.charCodeAt(0));

function find(bytes: Uint8Array, what: Uint8Array, from = 0, to = bytes.length) {
  const end = Math.min(to, bytes.length) - what.length, a = what[0];
  outer: for (let i = bytes.indexOf(a, from); i >= 0 && i <= end; i = bytes.indexOf(a, i + 1)) {
    for (let k = 1; k < what.length; k++) if (bytes[i + k] !== what[k]) continue outer;
    return i;
  }
  return -1;
}

/** The payload of a Serato tag ("BeatGrid" or "Tempo Map"), from an MP3's ID3 tag or an M4A's atoms. */
function payload(bytes: Uint8Array, label: string, key: string): Uint8Array | null {
  // MP3: the GEOB frame's description, then its data.
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    const size = (bytes[6] & 127) << 21 | (bytes[7] & 127) << 14 | (bytes[8] & 127) << 7 | bytes[9] & 127;
    const at = find(bytes, ascii('Serato ' + label + '\0'), 10, 10 + size);
    if (at < 0) return null;
    // The frame's size sits 4 bytes into its header; find the header to know where the data ends.
    const head = find(bytes, ascii('GEOB'), Math.max(10, at - 64), at);
    if (head < 0) return null;
    const v4 = bytes[3] === 4, s = bytes.subarray(head + 4, head + 8);
    const length = v4 ? (s[0] & 127) << 21 | (s[1] & 127) << 14 | (s[2] & 127) << 7 | s[3] & 127 : s[0] << 24 | s[1] << 16 | s[2] << 8 | s[3];
    return bytes.slice(at + label.length + 8, head + 10 + length);
  }
  // M4A: name atom "key", then a data atom of base64 text.
  const name = find(bytes, ascii('name\0\0\0\0' + key));
  if (name < 0) return null;
  const data = find(bytes, ascii('data'), name, name + 64);
  if (data < 0) return null;
  const length = new DataView(bytes.buffer, bytes.byteOffset + data - 4, 4).getUint32(0);
  const text = new TextDecoder().decode(bytes.subarray(data + 12, data - 4 + length)).replace(/[^A-Za-z0-9+/]/g, '');
  let raw: Uint8Array;
  try { raw = Uint8Array.from(atob(text.slice(0, text.length - (text.length % 4 === 1 ? 1 : 0)) + '='.repeat(-text.length & 3 & (text.length % 4 === 1 ? 0 : 3))), c => c.charCodeAt(0)); } catch { return null; }
  const prefix = ascii('application/octet-stream\0\0Serato ' + label + '\0');
  return find(raw, prefix, 0, prefix.length) === 0 ? raw.slice(prefix.length) : null;
}

/** A base64 text atom's bytes, as a number. */
function numberAtom(bytes: Uint8Array, key: string) {
  const name = find(bytes, ascii('name\0\0\0\0' + key));
  if (name < 0) return 0;
  const data = find(bytes, ascii('data'), name, name + 64);
  if (data < 0) return 0;
  const length = new DataView(bytes.buffer, bytes.byteOffset + data - 4, 4).getUint32(0);
  try { return [...atob(new TextDecoder().decode(bytes.subarray(data + 12, data - 4 + length)).trim())].reduce((n, c) => n * 256 + c.charCodeAt(0), 0); } catch { return 0; }
}

/**
 * Seconds to add to a Serato time so it matches the decoded audio. Serato
 * counts an M4A from before its encoder delay and an MP3 from its first
 * decoded sample; the decoder here drops the delay from both, as an edit list
 * or a LAME header says.
 */
function shift(bytes: Uint8Array) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    const start = 10 + ((bytes[6] & 127) << 21 | (bytes[7] & 127) << 14 | (bytes[8] & 127) << 7 | bytes[9] & 127);
    const frame = bytes.indexOf(0xff, start);
    if (frame < 0 || (bytes[frame + 1] & 0xe0) !== 0xe0) return 0;
    const rates = [[11025, 12000, 8000], [0, 0, 0], [22050, 24000, 16000], [44100, 48000, 32000]][bytes[frame + 1] >> 3 & 3];
    const rate = rates[bytes[frame + 2] >> 2 & 3];
    // The LAME extension follows the Xing or Info header and whichever of its fields the flags say are there.
    let xing = find(bytes, ascii('Xing'), frame, frame + 64);
    if (xing < 0) xing = find(bytes, ascii('Info'), frame, frame + 64);
    if (!rate || xing < 0) return 0;
    const flags = v.getUint32(xing + 4);
    const tag = xing + 8 + (flags & 1 ? 4 : 0) + (flags & 2 ? 4 : 0) + (flags & 4 ? 100 : 0) + (flags & 8 ? 4 : 0);
    const delay = bytes[tag + 21] << 4 | bytes[tag + 22] >> 4;
    return -(delay + 529) / rate;
  }
  const priming = numberAtom(bytes, 'primingoffset');
  // The sound track's own boxes, not those of a cover-art video track.
  let from = 0, to = 0;
  for (let at = find(bytes, ascii('trak')); at >= 4; at = find(bytes, ascii('trak'), at + 4)) {
    const end = at - 4 + v.getUint32(at - 4);
    if (find(bytes, ascii('soun'), at, end) >= 0) { from = at; to = end; break; }
  }
  if (!to) return 0;
  const mdhd = find(bytes, ascii('mdhd'), from, to), elst = find(bytes, ascii('elst'), from, to);
  if (mdhd < 0) return 0;
  const scale = bytes[mdhd + 4] === 1 ? v.getUint32(mdhd + 24) : v.getUint32(mdhd + 16);
  let skipped = 0;
  if (elst >= 0 && v.getUint32(elst + 8) >= 1) skipped = bytes[elst + 4] === 1 ? Number(v.getBigInt64(elst + 20)) : v.getInt32(elst + 16);
  return scale > 0 ? (priming - Math.max(0, skipped)) / scale : 0;
}

/**
 * The song's Serato beatgrid, or null if it has none this can read. For a grid
 * with several tempo markers, the last section is used, since it covers the
 * most of a dance track.
 */
export function storedGrid(bytes: Uint8Array): StoredGrid | null {
  let first = NaN, bpm = NaN;
  const tempo = payload(bytes, 'Tempo Map', 'tempomap'), legacy = payload(bytes, 'BeatGrid', 'beatgrid');
  if (tempo && (tempo.length === 48 || tempo.length === 49) && tempo[0] === 2 && tempo[1] === 0) {
    const v = new DataView(tempo.buffer, tempo.byteOffset, tempo.length);
    const origin = v.getFloat64(4), count = v.getUint32(12), pos = v.getFloat64(16), b = v.getFloat64(24), unit = v.getFloat64(32);
    if (count === 1 && pos === 0 && unit === .25) { first = origin; bpm = b; }
  }
  if (!(bpm > 0) && legacy && legacy.length >= 14 && legacy[0] === 1 && legacy[1] === 0) {
    const v = new DataView(legacy.buffer, legacy.byteOffset, legacy.length), count = v.getUint32(2);
    if (count >= 1 && count <= 255 && legacy.length >= 6 + 8 * count) {
      first = v.getFloat32(6 + 8 * (count - 1)); bpm = v.getFloat32(10 + 8 * (count - 1));
    }
  }
  if (!(bpm >= 40 && bpm <= 300) || !Number.isFinite(first)) return null;
  first += shift(bytes);
  return { first, beat: 60 / bpm, bpm };
}
