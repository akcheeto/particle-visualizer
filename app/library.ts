// Any music folder, such as a DJ USB stick, as a tree, with ak's djgrab genre
// tags ("#techno# #prog-house#" in the Genre field) as filters.
import type { Entry } from './crate';

interface Found { name: string; genre: string; grouping: string; title: string; artist: string }
interface Song extends Found { tags: string[]; path: string }
interface Folder { folders: string[]; songs: Song[] }
/** `start` is where a disk's songs are, if that is known. */
interface Drive { root: string; label: string; removable: boolean; start?: string }

const TAG = /#([A-Za-z0-9][A-Za-z0-9._-]*)#/g;
const NONE = '(no tag)';
const tagsOf = (f: Found) => {
  // Genre is where djgrab writes. Older files have them in Grouping only.
  const from = /#[A-Za-z0-9][A-Za-z0-9._-]*#/.test(f.genre) ? f.genre : f.grouping;
  const tags = [...new Set([...from.matchAll(TAG)].map(m => m[1].toLowerCase()))];
  return tags.length ? tags : [NONE];
};
const saved = <T>(key: string, fallback: T): T => { try { return JSON.parse(localStorage.getItem(key) ?? '') ?? fallback; } catch { return fallback; } };

/** A song anywhere on the computer, to play. */
export const songAt = (path: string, title: string, artist: string): Entry => ({
  id: 'usb:' + path, title: title || path.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, ''), artist, bpm: 0, key: '', stems: null,
  url: '/file?path=' + encodeURIComponent(path),
});

export function library(box: HTMLElement, play: (entry: Entry, lane: number) => void, playing: () => (string | undefined)[]) {
  box.innerHTML = `
    <header><h2>USB library</h2><p></p></header>
    <div class="where"><span class="drives"></span><input type="text" spellcheck="false" aria-label="Folder to read"><button class="scan">Read</button></div>
    <div class="genres"><div class="chips"></div><span class="all"><button data-all="1">All</button><button data-all="0">None</button><button class="any">Random song</button></span></div>
    <div class="view"><span class="by" role="group" aria-label="Group by"><button data-by="folder">By folder</button><button data-by="tag">By tag</button></span><button class="deeper">Read one level deeper</button></div>
    <input class="search" type="search" placeholder="Search every song" aria-label="Search">
    <div class="tree"></div>`;
  const part = <T extends HTMLElement = HTMLElement>(q: string) => box.querySelector<T>(q)!;
  const note = part('header p'), where = part<HTMLInputElement>('.where input'), tree = part('.tree');
  const chips = part('.chips'), search = part<HTMLInputElement>('.search');
  // Each folder is read only when it is opened, one level at a time.
  const folders = new Map<string, Folder>(), reading = new Map<string, Promise<void>>();
  let root = '', failed = '';
  // Genres switched off. Everything new is on.
  const off = new Set<string>(saved<string[]>('library-off', []));
  const open = new Set<string>(saved<string[]>('library-open', []));
  where.value = localStorage.getItem('library-root') ?? '';
  let by = localStorage.getItem('library-by') === 'tag' ? 'tag' : 'folder';

  /** Windows and the Mac write paths with different slashes. */
  const slash = (path: string) => path.startsWith('/') ? '/' : '\\';
  const join = (dir: string, name: string) => dir.replace(/[\\/]$/, '') + slash(dir) + name;
  const everything = () => [...folders.values()].flatMap(f => f.songs);
  const words = () => search.value.toLowerCase().split(/\s+/).filter(Boolean);
  const passes = (s: Song, w = words()) => s.tags.some(t => !off.has(t)) &&
    w.every(x => (s.title + ' ' + s.artist + ' ' + s.name).toLowerCase().includes(x));
  /** Songs read so far that pass the filters, in the order the tree shows them. */
  const shown = (dir = root, w = words()): Song[] => {
    const f = folders.get(dir);
    if (!f) return [];
    return [...f.songs.filter(s => passes(s, w)), ...f.folders.flatMap(n => open.has(join(dir, n)) ? shown(join(dir, n), w) : [])];
  };
  const listed = () => by === 'folder' ? shown()
    : tagGroups().flatMap(([tag, list]) => open.has('#' + tag) ? list : []).filter((s, i, all) => all.indexOf(s) === i);
  /** Each genre with the songs read so far that have it and pass the filters. */
  const tagGroups = (w = words()) => {
    const groups = new Map<string, Song[]>();
    for (const s of everything()) if (passes(s, w)) for (const t of s.tags) if (!off.has(t)) groups.set(t, [...(groups.get(t) ?? []), s]);
    return [...groups].sort((a, b) => b[1].length - a[1].length);
  };
  const entryOf = (s: Song) => songAt(s.path, s.title, s.artist);
  // A genre shown alone stays alone while the rest of the stick is read.
  let alone = '';
  const isolate = (tag: string) => {
    alone = tag;
    const apply = () => {
      if (alone !== tag) return;
      off.clear();
      for (const s of everything()) for (const t of s.tags) if (t !== tag) off.add(t);
      keep(); draw();
    };
    apply();
    void readAll().then(apply);
  };

  type Listing = { folders: string[]; songs: Found[] };
  const keepFolder = (dir: string, got: Listing) => folders.set(dir, {
    folders: got.folders.sort((a, b) => a.localeCompare(b)),
    songs: got.songs.map(f => ({ ...f, tags: tagsOf(f), path: join(dir, f.name) })).sort((a, b) => a.name.localeCompare(b.name)),
  });

  function read(dir: string): Promise<void> {
    if (folders.has(dir)) return Promise.resolve();
    let job = reading.get(dir);
    if (!job) {
      job = fetch('/folder?path=' + encodeURIComponent(dir)).then(async r => {
        if (!r.ok) throw Error(r.status === 404 ? 'Not found: ' + dir : await r.text());
        keepFolder(dir, await r.json() as Listing);
      }).finally(() => reading.delete(dir));
      reading.set(dir, job);
      draw();
    }
    return job;
  }

  function showChips() {
    const count = new Map<string, number>();
    for (const s of everything()) for (const t of s.tags) count.set(t, (count.get(t) ?? 0) + 1);
    chips.replaceChildren(...[...count].sort((a, b) => b[1] - a[1]).map(([tag, n]) => {
      const b = document.createElement('button');
      b.className = 'chip';
      b.setAttribute('aria-pressed', String(!off.has(tag)));
      b.title = 'Click to switch on or off. Right-click to show only this genre.';
      b.innerHTML = '<span></span><small></small>';
      b.querySelector('span')!.textContent = tag === NONE ? tag : '#' + tag;
      b.querySelector('small')!.textContent = String(n);
      b.onclick = e => {
        if (e.shiftKey) return isolate(tag);
        alone = '';
        void readAll();
        if (off.has(tag)) off.delete(tag); else off.add(tag);
        keep(); draw();
      };
      b.oncontextmenu = e => { e.preventDefault(); isolate(tag); };
      return b;
    }));
  }

  function songRow(s: Song, on: Set<string | undefined>) {
    const row = document.createElement('div'), go = document.createElement('button');
    row.className = 'song-row' + (on.has('usb:' + s.path) ? ' on' : '');
    go.className = 'name';
    go.innerHTML = '<strong></strong><span></span>';
    go.querySelector('strong')!.textContent = s.title || s.name;
    go.querySelector('span')!.textContent = s.artist;
    go.title = s.path;
    go.onclick = () => { play(entryOf(s), 0); draw(); };
    const tags = document.createElement('span');
    tags.className = 'tags-of';
    for (const t of s.tags) {
      const i = document.createElement('i');
      i.textContent = t === NONE ? t : '#' + t;
      i.title = 'Right-click to show only this genre';
      i.oncontextmenu = e => { e.preventDefault(); isolate(t); };
      tags.append(i);
    }
    row.append(go, tags);
    return row;
  }

  function branch(dir: string, on: Set<string | undefined>, w: string[]): HTMLElement[] {
    const f = folders.get(dir);
    if (!f) return [Object.assign(document.createElement('p'), { className: 'wait', textContent: reading.has(dir) ? 'Reading…' : '' })];
    const items: HTMLElement[] = f.folders.map(name => {
      const path = join(dir, name), d = document.createElement('details'), sum = document.createElement('summary');
      d.open = open.has(path);
      sum.innerHTML = '<span></span><small></small>';
      sum.querySelector('span')!.textContent = name;
      const inside = folders.get(path);
      if (inside) {
        const n = inside.songs.filter(s => passes(s, w)).length;
        sum.querySelector('small')!.textContent = (n === inside.songs.length ? String(n) : `${n} of ${inside.songs.length}`) + (inside.folders.length ? ` · ${inside.folders.length} folders` : '');
      }
      d.ontoggle = () => {
        if (d.open === open.has(path)) return;   // set while drawing
        if (d.open) { open.add(path); void read(path).then(draw, draw); } else open.delete(path);
        keep(); draw();
      };
      d.append(sum);
      if (d.open) d.append(...branch(path, on, w));
      return d;
    });
    const songs = f.songs.filter(s => passes(s, w));
    items.push(...songs.map(s => songRow(s, on)));
    if (f.songs.length && !songs.length) items.push(Object.assign(document.createElement('p'), { className: 'wait', textContent: `${f.songs.length} songs hidden by the filters` }));
    return items;
  }

  function byTag(on: Set<string | undefined>, w: string[]): HTMLElement[] {
    return tagGroups(w).map(([tag, list]) => {
      const key = '#' + tag, d = document.createElement('details'), sum = document.createElement('summary');
      d.open = open.has(key);
      sum.innerHTML = '<span></span><small></small>';
      sum.querySelector('span')!.textContent = tag === NONE ? tag : '#' + tag;
      sum.querySelector('small')!.textContent = String(list.length);
      sum.oncontextmenu = e => { e.preventDefault(); isolate(tag); };
      d.ontoggle = () => {
        if (d.open === open.has(key)) return;
        if (d.open) open.add(key); else open.delete(key);
        keep(); draw();
      };
      d.append(sum);
      if (d.open) d.append(...list.map(s => songRow(s, on)));
      return d;
    });
  }

  /** Read the whole tree in one request, or one folder at a time if that fails, so every song and tag is there. */
  let fullRead: Promise<void> | null = null;
  function readAll() {
    const top = root;
    fullRead ??= (async () => {
      const r = await fetch('/tree?path=' + encodeURIComponent(top)).catch(() => null);
      if (r?.ok && top === root) {
        const got = await r.json() as Record<string, Listing>;
        if (top === root) for (const [below, f] of Object.entries(got)) keepFolder(below ? join(top, below) : top, f);
      }
      while (await deeper());
    })().finally(() => { fullRead = null; draw(); });
    draw();
    return fullRead;
  }

  /** Read every folder not read yet at the shallowest level that has some. Says whether there were any. */
  async function deeper(): Promise<boolean> {
    const unread: string[] = [];
    const look = (dir: string) => {
      for (const name of folders.get(dir)?.folders ?? []) {
        const path = join(dir, name);
        if (folders.has(path)) look(path); else unread.push(path);
      }
    };
    if (root) look(root);
    if (!unread.length) return false;
    const depth = (p: string) => p.split(slash(p)).length, least = Math.min(...unread.map(depth));
    for (const path of unread.filter(p => depth(p) === least)) { await read(path).catch(() => folders.set(path, { folders: [], songs: [] })); draw(); }
    return true;
  }

  function draw() {
    const all = everything(), w = words(), on = new Set(playing());
    // A search looks through every song read, not only the open folders.
    const found = w.length ? all.filter(s => passes(s, w)) : null, matching = all.filter(s => passes(s, w)).length;
    note.textContent = failed || (fullRead ? `Reading every folder… ${all.length} songs in ${folders.size} folders so far` : root
      ? `${all.length} songs in ${folders.size} ${folders.size === 1 ? 'folder' : 'folders'}` + (matching < all.length ? `, ${matching} match` : '')
      : 'Pick your USB stick, or type a folder, then Read.');
    showChips();
    const top = tree.scrollTop;
    tree.replaceChildren(...(!root ? [] : found ? found.map(s => songRow(s, on)) : by === 'tag' ? byTag(on, w) : branch(root, on, w)));
    box.querySelectorAll<HTMLButtonElement>('[data-by]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.by === by)));
    tree.scrollTop = top;
  }

  function keep() {
    localStorage.setItem('library-off', JSON.stringify([...off]));
    localStorage.setItem('library-open', JSON.stringify([...open]));
  }

  /** Start at a folder: read only it, and the folders inside it that were left open. */
  async function start(otherwise = '') {
    const at = where.value.trim().replace(/[\\/]+$/, '').replace(/^([A-Za-z]:)$/, '$1\\');
    if (!at) return;
    if (at !== root) { folders.clear(); root = at; }
    else folders.delete(at);
    failed = '';
    try { await read(at); }
    catch (err) {
      if (otherwise) { where.value = otherwise; return start(); }
      failed = err instanceof Error ? err.message : String(err);
      root = '';
    }
    localStorage.setItem('library-root', where.value.trim());
    draw();
    // Reopen what was open, one level at a time.
    const again = async (dir: string): Promise<void> => {
      for (const name of folders.get(dir)?.folders ?? []) {
        const path = join(dir, name);
        if (!open.has(path)) continue;
        await read(path).catch(() => open.delete(path));
        draw();
        await again(path);
      }
    };
    // Then everything on it, so every song and tag is there to search and filter.
    if (root) await readAll();
  }

  let sticks = new Set<string>();
  /** Lists the disks. Returns a stick that has just been put in, to move to. */
  async function showDrives() {
    const list: Drive[] = await fetch('/drives').then(r => (r.ok ? r.json() : [])).catch(() => []);
    part('.drives').replaceChildren(...list.map(d => {
      const b = document.createElement('button');
      b.className = d.removable ? 'usb' : '';
      b.textContent = d.root.startsWith('/') ? d.label : d.root.slice(0, 2) + (d.label ? ' ' + d.label : '');
      b.title = d.removable ? 'USB stick' : 'Drive';
      // A DJ stick keeps its songs in \music: start there, or at the top when it isn't there.
      b.onclick = () => { where.value = d.start ?? d.root + 'music'; void start(d.root); };
      return b;
    }));
    const usb = list.find(d => d.removable), known = list.find(d => d.start);
    if (!known) {
      if (!where.value && usb) where.value = usb.root + 'music';
      return '';
    }
    // On a Mac, a stick that has been put in since the last look goes first.
    // Without one, start in the last folder if its disk is still there.
    const here = (d: Drive) => (where.value + '/').startsWith(d.root), fresh = list.find(d => d.removable && !sticks.has(d.root));
    sticks = new Set(list.filter(d => d.removable).map(d => d.root));
    if (fresh && !here(fresh)) { where.value = fresh.root + 'music'; return fresh.root; }
    if (!list.some(here)) where.value = known.start!;
    return '';
  }

  part('.scan').onclick = () => void start();
  box.querySelectorAll<HTMLButtonElement>('[data-by]').forEach(b => {
    b.onclick = () => { by = b.dataset.by === 'tag' ? 'tag' : 'folder'; localStorage.setItem('library-by', by); if (by === 'tag') void readAll(); draw(); };
  });
  part('.deeper').onclick = () => void deeper().then(more => { if (!more) note.textContent = 'Every folder has been read.'; });
  where.onkeydown = e => { if (e.key === 'Enter') void start(); };
  search.oninput = draw;
  box.querySelectorAll<HTMLButtonElement>('[data-all]').forEach(b => {
    b.onclick = () => {
      alone = '';
      off.clear();
      if (b.dataset.all === '0') for (const s of everything()) for (const t of s.tags) off.add(t);
      keep(); draw();
    };
  });
  part('.any').onclick = () => {
    const list = by === 'tag' ? everything().filter(s => passes(s)) : shown();
    if (list.length) { play(entryOf(list[Math.floor(Math.random() * list.length)]), 0); draw(); }
  };

  let first = true;
  return {
    /** Called when the panel opens. Reads the starting folder the first time. */
    show() {
      void showDrives().then(stick => { if (where.value && (first || (stick && !root.startsWith(stick)))) void start(stick); first = false; });
      draw();
    },
    /** The song after this one among those shown, for a deck that carries on. */
    next(id: string): Entry | undefined {
      const list = listed(), at = list.findIndex(s => 'usb:' + s.path === id);
      return at < 0 ? undefined : list[at + 1] && entryOf(list[at + 1]);
    },
    refresh: draw,
  };
}
