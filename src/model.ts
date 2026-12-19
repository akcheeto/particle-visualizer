// A song and a clip of it on a timeline: the parts of the mix model the particle lanes read.

export const STEMS = ['drums', 'bass', 'vocals', 'other'] as const;
export type StemId = (typeof STEMS)[number];

// Reserve the retired bass stem slot so vocals and other keep their saved indices.
const PROGRAM_PARAMS = ['vol', 'low', 'mid', 'high', 'filter', 'echo', 'reverb', 'drums', null, 'vocals', 'other'] as const;
export const PARAMS = PROGRAM_PARAMS.filter(p => p !== null);
export type ParamId = (typeof PARAMS)[number];

export const PARAM_DEFAULT: Record<ParamId, number> = {
  vol: 1, low: 0.5, mid: 0.5, high: 0.5, filter: 0.5, echo: 0, reverb: 0, drums: 1, vocals: 1, other: 1,
};

export interface Song {
  id: string;
  title: string;
  artist: string;
  genre: string;
  bpm: number;
  key: string;
  /** Seconds from the start of the audio to beat 0 (a downbeat). */
  firstBeat: number;
  /** Measured in the loader, before the first arrangement is built. */
  analyzedGrid?: GridAnchor[];
  /** Original tempo and downbeats imported from the source, in decoded seconds. */
  serato?: { format: 'Tempo Map' | 'BeatGrid'; bpm: number; anchors: GridAnchor[] };
  /** Usable length in beats. */
  beats: number;
  stems: Record<StemId, string>;
}

/** A source-time anchor for a beat in a flexible beatgrid. `t` is seconds into the audio. */
export interface GridAnchor { b: number; t: number; manual?: boolean }

export interface Pt { b: number; v: number }

export interface Loop {
  /** Song beat where the looped slice starts. */
  at: number;
  /** Length of the slice in beats. */
  len: number;
  /** Total region length, including the first pass. */
  dur: number;
  /** Insert repeats into the arrangement. Legacy loops and end fills stay in place. */
  insert?: boolean;
}

export interface Clip {
  /** Index into the day's songs (also the engine deck). */
  song: number;
  /** Where the clip starts on the timeline, in seconds. */
  start: number;
  /** Arranged beat at the left trim, including any preceding repeats. */
  inBeat: number;
  /** Box length in beats, including any trailing silence beyond the source. */
  len: number;
  lanes: Partial<Record<ParamId, Pt[]>>;
  loops: Loop[];
  echoBeats: number;
  /** Tempo this track plays at (time-stretched, pitch kept). Defaults to the song's own. */
  bpm: number;
  /** Silenced as a whole; it keeps its place and automation. */
  muted?: boolean;
  /** Source beat to audio-time map. One anchor is a fixed grid; more anchors follow drift. */
  grid: GridAnchor[];
}


// The timeline is real time (seconds). Every track runs at its own BPM, so its beats are
// 60 / bpm seconds apart: change a track's BPM and its whole grid stretches or squeezes.
export const beatSec = (c: Clip) => 60 / c.bpm;
export const clipEnd = (c: Clip) => c.start + c.len * beatSec(c);

/** The first pass already occupies its slice of the original recording. */
export const insertedBeats = (l: Loop) => l.insert ? Math.max(0, l.dur - l.len) : 0;

/** Source beat -> first occurrence in the clip, before conversion to seconds. */
export function arrangedBeat(c: Clip, source: number): number {
  let b = source;
  for (const l of c.loops) {
    if (b < l.at + l.len) break;
    b += insertedBeats(l);
  }
  return b;
}

export function audioEndBeat(c: Clip, song: Song): number {
  let end = arrangedBeat(c, song.beats);
  for (const l of c.loops) end = Math.max(end, l.at + l.dur);
  return Math.min(c.inBeat + c.len, end);
}

/** Rebuild from the start of the gesture, so dragging back undoes every shift. */

/** Timeline seconds -> arranged beat. */
export const toSong = (c: Clip, t: number) => c.inBeat + (t - c.start) / beatSec(c);

export function gridTime(c: Clip, song: Song, beat: number): number {
  const grid = c.grid;
  const fallback = 60 / song.bpm;
  if (!grid.length) return song.firstBeat + beat * fallback;
  if (grid.length === 1) return grid[0].t + (beat - grid[0].b) * fallback;
  let i = 1;
  while (i < grid.length - 1 && beat > grid[i].b) i++;
  const a = grid[i - 1], z = grid[i];
  const slope = (z.t - a.t) / Math.max(1e-6, z.b - a.b);
  return a.t + (beat - a.b) * slope;
}


export function evalLane(pts: Pt[] | undefined, b: number, def: number): number {
  if (!pts || pts.length === 0) return def;
  if (b < pts[0].b) return pts[0].v;
  const last = pts[pts.length - 1];
  if (b >= last.b) return last.v;
  let lo = 0, hi = pts.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (pts[m].b > b) hi = m; else lo = m + 1; }
  const a = pts[hi - 1], z = pts[hi];
  const span = z.b - a.b;
  return span <= 1e-6 ? z.v : a.v + (z.v - a.v) * ((b - a.b) / span);
}

/** Fold each repetition and subtract preceding inserts before looking up the source grid. */
export function sourceBeat(c: Clip, b: number): number {
  let offset = 0;
  for (const l of c.loops) {
    if (b < l.at) break;
    if (b < l.at + l.dur) return l.at - offset + ((b - l.at) % l.len);
    offset += insertedBeats(l);
  }
  return b - offset;
}

