// Songs from the crate folder, or dropped on the window, and the decks that play them.
import { laneData, type Heard } from '../src/particle-lane';
import { beadField } from '../src/beads';
import { STEMS, type Clip, type Song, type StemId } from '../src/model';
import { RATE } from './listen';
import SongWorker from './song.worker?worker&inline';
import type { Job, Measured, PackJob, RiserJob } from './song.worker';
import { findBuilds, type Build, type Sound } from './riser';
import { outdated, unpack, type Fresh } from './saved';
import { gridOf, hitsOf } from './grid';
import { storedGrid } from './serato';
import { SPECTRUM_HZ, SPECTRUM_STRIDE as STRIDE } from '../src/spectrum';

/** A song to play. `stems` is its stems file, when it has one. */
/** `tags` are the song's djgrab genre tags ("#techno#" in its Genre or Grouping) and its Crate\\Genres folder. */
export interface Entry { id: string; title: string; artist: string; bpm: number; key: string; stems: Song | null; file?: File; url?: string; genre?: string; tags?: string[] }
interface Listed { file: string; title: string; artist: string; bpm: string; key: string; stems: Song | null; genre?: string; tagged?: string }
const TAG = /#([A-Za-z0-9][A-Za-z0-9._-]*)#/g;

const LONGEST = 20 * 60;   // seconds that fit comfortably in memory
const named = (file: string) => {
  const name = file.replace(/\.[^.]+$/, ''), cut = name.indexOf(' - ');
  return cut < 0 ? { artist: '', title: name } : { artist: name.slice(0, cut), title: name.slice(cut + 3) };
};

export async function readCrate(): Promise<Entry[]> {
  const r = await fetch('/crate');
  if (!r.ok) throw Error(await r.text());
  return (await r.json() as Listed[]).map(({ file, title, artist, bpm, key, stems, genre, tagged }) => {
    const tags = [...new Set([...(genre ? [genre.toLowerCase()] : []), ...[...(tagged ?? '').matchAll(TAG)].map(m => m[1].toLowerCase())])];
    const guess = named(file.slice(file.lastIndexOf('/') + 1));
    // Test songs sit in Crate\Genres\GENRE: their names have slashes, which stay as they are.
    return { id: file, title: title || guess.title, artist: artist || (title ? '' : guess.artist),
      bpm: stems?.bpm || parseFloat(bpm) || 0, key: stems?.key || key, stems, tags,
      ...(genre ? { genre, url: '/song/' + file.split('/').map(encodeURIComponent).join('/') } : {}) };
  });
}
export const dropped = (file: File): Entry =>
  ({ id: 'dropped ' + file.name + file.size, ...named(file.name), bpm: 0, key: '', stems: null, file });

/** `first` and `beat` place the bar lines, in seconds. `first` is null when no grid is known. `stored` is true when the grid is the song's own Serato beatgrid. */
interface Lane { read: ReturnType<typeof laneData>; bpm: number; first: number | null; beat: number; bar: number; builds: Build[]; stored: boolean }
const ready = new Map<string, Lane>();

async function get(url: string, signal: AbortSignal) {
  const r = await fetch(url, { signal });
  if (!r.ok) throw Error(await r.text());
  return r;
}
async function decode(data: ArrayBuffer) {
  const sound = await new OfflineAudioContext(2, 1, RATE).decodeAudioData(data);
  const l = sound.getChannelData(0);
  return { l, r: sound.numberOfChannels > 1 ? sound.getChannelData(1) : l, seconds: sound.duration };
}
function measure<T extends Measured | Sound[] | ArrayBuffer = Measured>(job: Job | RiserJob | PackJob, signal: AbortSignal, progress: (part: number) => void = () => {}) {
  return new Promise<T>((resolve, reject) => {
    const worker = new SongWorker();
    const end = () => { worker.terminate(); signal.removeEventListener('abort', stop); };
    const stop = () => { end(); reject(signal.reason); };
    signal.addEventListener('abort', stop);
    worker.onmessage = ({ data }: MessageEvent<T | number>) => {
      if (typeof data === 'number') progress(data);
      else { end(); resolve(data); }
    };
    worker.onerror = e => { end(); reject(Error(e.message)); };
    worker.postMessage(job, 'fresh' in job ? [] : job.l === job.r ? [job.l.buffer] : [job.l.buffer, job.r.buffer]);
  });
}

interface Kept { file: ArrayBuffer | null; hash: string | null }
/** What was saved the last time a song was read, and the hash to save it under. A program that saves nothing gives neither. */
async function recall(entry: Entry, signal: AbortSignal): Promise<Kept> {
  if (entry.file || entry.stems) return { file: null, hash: null };
  const r = await fetch('/visual?' + (entry.url ? entry.url.split('?')[1] : 'song=' + encodeURIComponent(entry.id)), { signal }).catch(() => null);
  return { file: r?.ok ? await r.arrayBuffer() : null, hash: r?.headers.get('Song-Hash') ?? null };
}
/** Read a finished mix from start to end. */
async function hear(data: Blob, signal: AbortSignal, progress?: (part: number) => void): Promise<Fresh & { heard: Heard; sounds: Sound[] }> {
  const { l, r, seconds } = await decode(await data.arrayBuffer());
  signal.throwIfAborted();
  const again = l.slice(), other = r === l ? again : r.slice();
  const [m, sounds] = await Promise.all([measure({ l, r, stem: null }, signal, progress), measure<Sound[]>({ l: again, r: other, rising: true }, signal)]);
  return { heard: { spectrum: { drums: m.spectrum, bass: new Uint8Array(0), vocals: m.tune!, other: m.rest! }, drumWave: m.drumWave!, claps: m.claps }, sounds, seconds };
}
async function save(fresh: Fresh, { hash, file }: Kept, signal: AbortSignal) {
  if (hash) await fetch('/visual?hash=' + hash, { method: 'POST', body: await measure<ArrayBuffer>({ fresh, hash, old: file }, signal) });
}

/** Everything a lane needs to know about a song, from its stems, from what was saved about it, or from the song itself. */
async function study(entry: Entry, data: Blob, saved: Promise<Kept>, seconds: number, signal: AbortSignal, progress: (part: number) => void): Promise<Lane> {
  const known = ready.get(entry.id);
  if (known) return known;
  const { stems } = entry;
  // Build-ups are looked for in the finished mix, in bars if the tempo is known.
  const tempo = stems?.serato?.bpm ?? stems?.bpm ?? entry.bpm, bar = tempo > 0 ? 240 / tempo : 1.8;
  const grid = stems ? stems.serato?.anchors[0] ?? { b: 0, t: stems.firstBeat ?? 0 } : null;
  const rises = (sounds: Sound[]) => findBuilds(sounds, bar, grid ? ((grid.t - grid.b * bar / 4) % bar + bar) % bar : 0, !!grid);
  let heard: Heard, builds: Build[];
  if (stems) {
    const building = data.arrayBuffer().then(decode).then(({ l, r }) => measure<Sound[]>({ l, r, rising: true }, signal)).then(rises).catch(() => []);
    let done = 0;
    const parts = await Promise.all(STEMS.map(async stem => {
      const sound = await decode(await (await get('/stem/' + stem + '/' + encodeURIComponent(entry.id), signal)).arrayBuffer());
      const part = await measure({ l: sound.l, r: sound.r, stem }, signal);
      progress(++done / STEMS.length);
      return part;
    }));
    heard = { spectrum: Object.fromEntries(STEMS.map((s, i) => [s, parts[i].spectrum])) as Record<StemId, Uint8Array>,
      drumWave: parts[STEMS.indexOf('drums')].drumWave! };
    builds = await building;
  } else {
    const kept = await saved, old = kept.file && await unpack(kept.file);
    const now = old ?? await hear(data, signal, progress);
    heard = now.heard; builds = rises(now.sounds);
    // Save a song read for the first time. One saved by an older version shows as
    // it is, and is read again meanwhile, for the next time.
    const late = new AbortController().signal;
    void (async () => {
      if (!old) await save(now, kept, late);
      else if (kept.hash && outdated(kept.file).length) await save(await hear(data, late), kept, late);
    })().catch(() => {});
  }
  // The lane code thinks in beats. Beat zero may sit anywhere, so a song with no known grid works too.
  const bpm = stems?.serato?.bpm ?? stems?.bpm ?? 120;
  const anchor = stems?.serato?.anchors[0] ?? { b: 0, t: stems?.firstBeat ?? 0 };
  const first = anchor.t - anchor.b * 60 / bpm;
  const song = { bpm, beats: 1e6, firstBeat: first } as Song;
  const clip: Clip = { song: 0, start: 0, inBeat: -first * bpm / 60, len: seconds * bpm / 60,
    lanes: {}, loops: [], echoBeats: 1, bpm, grid: [{ b: 0, t: first }] };
  const lane = { read: laneData(clip, song, heard), bpm, first: stems ? first : null, beat: 60 / bpm, bar, builds, stored: !!stems?.serato };
  // With no grid of its own, a song gets one from its kicks, for the bar lines.
  // A song's own Serato beatgrid comes first: it is the grid it was beatmatched with.
  const own = stems ? null : storedGrid(new Uint8Array(await data.arrayBuffer()));
  if (own) { lane.beat = own.beat; lane.first = own.first; lane.stored = true; }
  else if (!stems) {
    const found = gridFromDrums(heard.spectrum.drums, heard.claps, entry.bpm);
    if (found) { lane.beat = found.beat; lane.first = found.first; }
  }
  ready.set(entry.id, lane);
  return lane;
}

/** How strong a clap must be to count toward the beat. */
const CLAP = .3;
/** Where the kicks and claps start in a measured song, and the grid they keep. */
function gridFromDrums(drums: Uint8Array, claps: Float32Array | undefined, bpm: number) {
  const kicks: [number, number][] = [], snaps: [number, number][] = [], n = drums.length / STRIDE;
  for (let j = 0, last = -1000, before = 0; j < n; j++) {
    const level = drums[j * STRIDE + 3];
    if (j - last > 20 && level >= 48 && level - before > 22) { last = j; kicks.push([j / SPECTRUM_HZ, level / 255]); }
    before = level;
  }
  for (let j = 1, last = -1000; claps && j < n - 1; j++) {
    const c = claps[j];
    if (c > CLAP && c >= claps[j - 1] && c > claps[j + 1] && j - last > 20) { last = j; snaps.push([j / SPECTRUM_HZ, c]); }
  }
  return gridOf(hitsOf(kicks, snaps), bpm);
}

/** One lane: a song, its sound, and its own grains. */
export function deck(seed: number) {
  const sound = new Audio(), beads = beadField(seed);
  let job = new AbortController(), url = '';
  const self = {
    sound, beads, entry: null as Entry | null, lane: null as Lane | null, loading: 0, trouble: '',
    now: 0, span: 0, aspect: 0,
    async load(entry: Entry) {
      self.eject();
      const { signal } = job = new AbortController();
      self.entry = entry; self.loading = 0; self.trouble = '';
      try {
        const saved = recall(entry, signal).catch(() => ({ file: null, hash: null }));
        const data: Blob = entry.file ?? await (await get(entry.url ?? '/song/' + encodeURIComponent(entry.id), signal)).blob();
        signal.throwIfAborted();
        sound.src = url = URL.createObjectURL(data);
        await new Promise<void>((resolve, reject) => {
          sound.onloadedmetadata = () => resolve();
          sound.onerror = () => reject(Error('This file can’t be played here.'));
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
        if (!(sound.duration <= LONGEST)) throw Error('This file is longer than 20 minutes. Play it in another app and pick that app as the source.');
        const lane = await study(entry, data, saved, sound.duration, signal, part => { if (!signal.aborted) self.loading = part; });
        signal.throwIfAborted();
        self.lane = lane; self.now = 0;
        await sound.play();
      } catch (err) {
        if (signal.aborted) return;
        self.trouble = err instanceof Error ? err.message : String(err);
      }
    },
    eject() {
      job.abort(new DOMException('Replaced', 'AbortError'));
      sound.pause();
      sound.onloadedmetadata = sound.onerror = null;
      sound.removeAttribute('src'); sound.load();
      if (url) URL.revokeObjectURL(url);
      url = ''; self.entry = self.lane = null; self.trouble = '';
    },
  };
  return self;
}
export type Deck = ReturnType<typeof deck>;
