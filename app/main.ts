import '@fontsource-variable/geist/wght.css';
import '@fontsource-variable/geist-mono/wght.css';
import '@fontsource-variable/unbounded/wght.css';
import './app.css';
import { beadField, BEADS, wallAt } from '../src/beads';
import { inkLayer } from '../src/ink';
import { smooth } from '../src/particle-lane';
import ListenWorker from './listen.worker?worker&inline';
import { liveLane } from './live-lane';
import { camelot } from '../src/camelot';
import { riserAt } from './riser';
import { deck, dropped, readCrate, type Deck, type Entry } from './crate';
import { library } from './library';

const find = <T extends HTMLElement = HTMLButtonElement>(s: string) => document.querySelector<T>(s)!;
const canvas = find<HTMLCanvasElement>('#stage'), g = canvas.getContext('2d', { alpha: false })!;
const status = find<HTMLElement>('[role=status]'), pick = find('#pick'), sources = find<HTMLElement>('#sources');
const panel = find<HTMLElement>('#look'), adjust = find('#adjust');
const shelf = find<HTMLElement>('#crate'), songs = find('#songs');

// ---- look -----------------------------------------------------------------------

// Every slider starts at nothing and ends well past the normal look. The
// defaults are the look ak picked on 2026-12-18.
const DEFAULTS = {
  energy: 194, persistence: 27, vertical: 121, horizontal: 65, explode: 29, zoom: 49, red: 78, blue: 35, purple: 56,
  pull: 100, kickLength: 210, release: 100, clap: 100, amount: 93, grain: 40, spread: 85, playhead: 72,
  fullness: 100, middle: 0,
};
type Knob = keyof typeof DEFAULTS;
const knobs = { ...DEFAULTS };
// Settings are kept by the program, in a file next to it, within a quarter of
// a second of any change. The browser keeps a copy in case that folder can't be
// written to. The newer of the two counts.
interface Kept { at: number; settings: Partial<typeof DEFAULTS>; riser: boolean; neural?: boolean; source: unknown }
const read = (text: string | null) => { try { return JSON.parse(text ?? 'null'); } catch { return null; } };
let first = false;   // nothing has been filed yet
const kept: Kept = await (async () => {
  const own: Kept = read(localStorage.getItem('kept')) ?? { at: 0, settings: read(localStorage.getItem('settings')) ?? {}, riser: localStorage.getItem('riser') === '1', source: read(localStorage.getItem('source')) };
  const filed: Kept | null = await fetch('/settings').then(r => { first = r.status === 404; return r.ok ? r.text() : null; }).then(read).catch(() => null);
  return filed?.settings && filed.at >= own.at ? filed : own;
})();
let saving = 0, sending = false, unsent = false;
async function send() {
  if (sending) { unsent = true; return; }   // one at a time, so an older save never lands last
  sending = true; unsent = false;
  await fetch('/settings', { method: 'POST', body: JSON.stringify(kept), keepalive: true }).catch(() => {});
  sending = false;
  if (unsent) void send();
}
function keep(change: Partial<Kept>) {
  Object.assign(kept, change, { at: Date.now() });
  localStorage.setItem('kept', JSON.stringify(kept));
  // Saving goes on during a long drag too. It doesn't wait for the hand to stop.
  saving ||= window.setTimeout(() => { saving = 0; void send(); }, 250);
}
addEventListener('pagehide', () => { if (saving) { clearTimeout(saving); saving = 0; void send(); } });
if (first) keep({});
{
  const saved = kept.settings;
  for (const id of Object.keys(DEFAULTS) as Knob[]) if (Number.isFinite(saved[id])) knobs[id] = saved[id]!;
}
const slider = (id: Knob, label: string, max: number) =>
  `<label data-band="${id}">${label}<output></output><input type="range" name="${id}" min="0" max="${max}" data-unit="%"></label>`;
panel.innerHTML = `
  <h2>Movement</h2>
  ${slider('energy', 'Energy', 400)}${slider('persistence', 'Persistence', 100)}
  ${slider('vertical', 'Vertical movement', 400)}${slider('horizontal', 'Horizontal movement', 400)}
  ${slider('explode', 'Kick explosion', 400)}
  <button id="riser" aria-pressed="false">Follow risers</button>
  <button id="neural" aria-pressed="false" hidden title="Live sound only: a model learned from music decides where kicks start">Neural kicks</button>
  <h2>Colors</h2>
  ${slider('red', 'Red: kicks and bass', 400)}${slider('blue', 'Blue: mids and melody', 100)}${slider('purple', 'Purple: highs', 100)}
  ${slider('fullness', 'Fuller with melody', 300)}
  <h2>View</h2>
  ${slider('zoom', 'Zoom', 100)}${slider('amount', 'Particle amount', 300)}${slider('grain', 'Grain size', 400)}${slider('spread', 'Spread', 100)}
  <details><summary>Kicks and claps</summary>
    ${slider('pull', 'Kick pull', 200)}${slider('kickLength', 'Kick length', 600)}${slider('release', 'Release', 500)}
    ${slider('clap', 'Clap and snare burst', 400)}${slider('playhead', 'Now line position (live sound)', 100)}
    ${slider('middle', 'Clear the middle while red plays', 100)}
  </details>
  <button id="reset">Reset to defaults</button>`;
const inputs = [...panel.querySelectorAll('input')];
const shown = (input: HTMLInputElement) => input.parentElement!.querySelector('output')!;
function showKnobs() {
  for (const input of inputs) {
    input.value = String(knobs[input.name as Knob]);
    shown(input).textContent = input.value + input.dataset.unit;
  }
}
// Every finished change is a step that Ctrl+Z takes back and Ctrl+Y repeats.
const past: string[] = [], future: string[] = [];
let settled = JSON.stringify(knobs);
const keepKnobs = () => keep({ settings: { ...knobs } });
function commitKnobs() {
  const next = JSON.stringify(knobs);
  if (next === settled) return;
  past.push(settled); future.length = 0;
  if (past.length > 200) past.shift();
  settled = next;
}
function travel(from: string[], to: string[]) {
  commitKnobs();
  const step = from.pop();
  if (!step) return;
  to.push(settled);
  Object.assign(knobs, JSON.parse(settled = step));
  keepKnobs(); showKnobs();
}
for (const input of inputs) {
  input.oninput = () => {
    knobs[input.name as Knob] = input.valueAsNumber;
    shown(input).textContent = input.value + input.dataset.unit;
    keepKnobs();
  };
  input.onchange = commitKnobs;
}
find('#reset').onclick = () => { Object.assign(knobs, DEFAULTS); keepKnobs(); showKnobs(); commitKnobs(); };
addEventListener('keydown', event => {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
  const key = event.key.toLowerCase(), redo = key === 'y' || (key === 'z' && event.shiftKey);
  if (!redo && key !== 'z') return;
  event.preventDefault();
  if (redo) travel(future, past); else travel(past, future);
});
showKnobs();

// Following risers, the two movement sliders are driven by the music. They only
// show and use the moving values: the settings underneath stay as they were,
// and come back when it is turned off.
const follow = find('#riser'), driven = ['vertical', 'horizontal'] as const;
let following = !!kept.riser, lift = 0, burst = 0, lastRiser = 0;
function showFollow() {
  follow.setAttribute('aria-pressed', String(following));
  for (const input of inputs) if (driven.includes(input.name as 'vertical')) input.disabled = following;
  lift = burst = lastRiser = 0;
  showKnobs();
}
follow.onclick = () => { following = !following; keep({ riser: following }); showFollow(); };

// Neural kicks: for live sound, a kick model learned from music decides where
// each kick starts, in place of the hand-made detector. The model is a file,
// KickModel.bin, next to the program; without it the button stays hidden.
const neuralButton = find('#neural');
let kickModel: ArrayBuffer | null = null, neural = !!kept.neural;
const sendModel = (to: Worker | null) => to?.postMessage({ model: neural && kickModel ? kickModel.slice(0) : null });
function showNeural() { neuralButton.hidden = !kickModel; neuralButton.setAttribute('aria-pressed', String(neural)); }
neuralButton.onclick = () => { neural = !neural; keep({ neural }); showNeural(); sendModel(worker); };
void fetch('/kick-model').then(r => r.ok ? r.arrayBuffer() : null).catch(() => null).then(bytes => {
  kickModel = bytes && bytes.byteLength > 8 ? bytes : null;
  showNeural(); sendModel(worker);
});
// How much red is going, eased so the cleared band doesn't flicker.
let cleared = 0;
showFollow();
/** A build-up lifts the grains and draws them in. The drop throws them out to the sides. */
const moved = (id: Knob) => Math.min(400, !following ? knobs[id]
  : id === 'vertical' ? knobs[id] * (1 + 1.5 * lift) : id === 'horizontal' ? knobs[id] * (1 - .75 * lift) * (1 + burst) : knobs[id]);
function followRisers(dt: number) {
  if (!following) return;
  let progress = 0;
  const on = loaded();
  if (on.length) {
    let fresh = 0;
    for (const d of on) if (d.lane) {
      const at = riserAt(d.lane.builds, d.sound.currentTime, d.lane.bar);
      progress = Math.max(progress, at.progress); fresh = Math.max(fresh, at.burst);
    }
    burst = fresh;
  } else {
    // Live, the drop is when a build-up that got somewhere suddenly lets go.
    progress = lane.quiet < 1.5 ? lane.riser : 0;
    burst *= Math.exp(-dt / 1.8);
    if (lastRiser > .4 && progress < .7 * lastRiser) { burst = Math.max(burst, lastRiser); lastRiser = 0; }
    lastRiser = progress > lastRiser ? progress : lastRiser + (progress - lastRiser) * Math.min(1, dt / .6);
  }
  lift += (progress - lift) * (1 - Math.exp(-dt / .12));
  if (!panel.hidden) for (const input of inputs) if (driven.includes(input.name as 'vertical')) {
    const value = String(Math.round(moved(input.name as Knob)));
    if (input.value !== value) { input.value = value; shown(input).textContent = value + input.dataset.unit; }
  }
}

/** The sliders in the units the lanes and grains use. */
function settings() {
  const part = (id: Knob) => moved(id) / 100, stay = part('persistence'), energy = part('energy');
  return {
    span: 12 * (.4 / 12) ** part('zoom'), playhead: part('playhead'),
    holdMs: 1500 * stay * stay, length: Math.max(.25, part('kickLength')), clap: part('clap') * Math.min(2, energy),
    // Shapes fade in over the first few percent, and start to stay for good past the middle.
    form: smooth(stay / .15), keep: smooth((stay - .55) / .45), grain: Math.max(.12, part('grain')),
    feel: { spread: 1.75 * part('spread'), pull: part('pull'), release: part('release'), flow: energy, energy,
      red: part('red'), blue: part('blue'), purple: part('purple'), vertical: part('vertical'), horizontal: part('horizontal'), burst: part('explode'), amount: part('amount') },
    fullness: part('fullness'), middle: part('middle'),
  };
}
type Settings = ReturnType<typeof settings>;

// A held melody fills the screen, even where the track itself is thin: a
// voice, more so the higher it sings, a lead synth that hangs on, and a
// build-up. More blue and purple grains come out while it lasts.
//   fill = 0.7 * voice * (0.4 + 0.6 * height) + 2.5 * max(0, held - 0.7) + build
// voice is how clearly something is sung (0 to 1), height where its pitch sits
// among the song's recent notes (0 lowest, 1 highest), held the mid range
// averaged over the last second or two (0 to 1), build how far a build-up has got.
function fuller() {
  let held = 0, fill = 0;
  return (data: Data, build: number, dt: number) => {
    const ease = (from: number, to: number, up: number, down: number) => from + (to - from) * (1 - Math.exp(-dt / (to > from ? up : down)));
    held = ease(held, data.now[1], .5, 2);
    const voice = data.voiced[0], height = (data.voiced[1] + 1) / 2;
    const want = Math.min(1, .7 * voice * (.4 + .6 * height) + 2.5 * Math.max(0, held - .7) + build);
    return fill = ease(fill, want, .5, 1.5);
  };
}
/** How many grains of each color a lane shows, with the melody filling it out. */
function filled(set: Settings, fill: number) {
  const more = fill * set.fullness;
  return { ...set.feel, keep: set.keep, blue: Math.min(1, set.feel.blue * (1 + 1.5 * more)), purple: Math.min(1, set.feel.purple * (1 + .8 * more)) };
}
const liveFill = fuller(), deckFill = new WeakMap<Deck, ReturnType<typeof fuller>>();

// ---- sound sources ----------------------------------------------------------------

interface App { name: string; file: string; pid: number; active: boolean; peak: number }
interface Input { name: string; input: number }
// What to listen to, by name, so it is found again after it restarts.
type Choice = { kind: 'all' } | { kind: 'app'; file: string; name: string } | { kind: 'input'; name: string };
let choice = (kept.source ?? null) as Choice | null;
let apps: App[] = [], lines: Input[] = [], worker: Worker | null = null, address = '', trouble = '', gone = false;
let lane = liveLane(), now = NaN, lastWall = NaN;

function listen(query: string) {
  worker?.terminate();
  worker = null; address = query; trouble = '';
  lane = liveLane(); now = NaN;
  if (!query) return;
  const mine = worker = new ListenWorker();
  mine.onmessage = ({ data }: MessageEvent<Float32Array | string>) => {
    if (mine !== worker) return;
    if (typeof data === 'string') { trouble = data; mine.terminate(); worker = null; address = ''; }
    else lane.push(data);
  };
  sendModel(mine);
  mine.postMessage(location.origin + '/audio?' + query);
}

/** Point at the chosen source, wherever it is now. */
function connect() {
  let query = '';
  // While the crate plays, nothing else is recorded.
  if (loaded().length) { if (address) listen(''); return; }
  if (choice?.kind === 'all') query = 'pid=0';
  else if (choice?.kind === 'app') {
    const { file } = choice, mine = apps.filter(a => a.file === file);
    // Stay with the process in use unless it has gone quiet and another hasn't.
    const current = mine.find(a => 'pid=' + a.pid === address);
    const best = mine.sort((a, b) => b.peak - a.peak || Number(b.active) - Number(a.active))[0];
    const target = current && (current.active || !best.active) ? current : best;
    query = target ? 'pid=' + target.pid : '';
  } else if (choice?.kind === 'input') {
    const { name } = choice, line = lines.find(l => l.name === name);
    query = line ? 'input=' + line.input : '';
  }
  if (query !== address) listen(query);
}
function choose(next: Choice) {
  choice = next;
  for (const d of decks) d.eject();
  showDecks();
  keep({ source: next });
  address = '';
  connect(); list(); say();
  open(sources, pick, false);
}

// An app counts as playing until it has been silent for a few seconds, so the
// list doesn't jump about in the gaps of a song.
const heardAt = new Map<string, number>();
const playing = (file: string) => performance.now() - (heardAt.get(file) ?? -Infinity) < 4000;

const rows = new Map<string, HTMLButtonElement>();
interface Row { key: string; label: string; group: number; pick: Choice; level?: number; off?: boolean }
function list() {
  const byFile = new Map<string, App>();
  for (const a of apps) {
    const b = byFile.get(a.file);
    if (!b || a.peak > b.peak || (a.active && !b.active)) byFile.set(a.file, a);
  }
  const items: Row[] = [
    ...[...byFile.values()].map((a): Row => (
      { key: 'app ' + a.file, label: a.name, group: playing(a.file) ? 0 : 1, pick: { kind: 'app', file: a.file, name: a.name }, level: a.peak, off: !playing(a.file) }))
      .sort((a, b) => a.group - b.group || a.label.localeCompare(b.label)),
    { key: 'all', label: 'Everything on this PC', group: 2, pick: { kind: 'all' } },
    ...lines.map((l): Row => ({ key: 'input ' + l.name, label: l.name, group: 3, pick: { kind: 'input', name: l.name } })),
  ];
  const chosen = choice && (choice.kind === 'all' ? 'all' : choice.kind === 'app' ? 'app ' + choice.file : 'input ' + choice.name);
  const order = items.map(i => i.group + i.key).join('\n');
  if (order !== sources.dataset.order) {
    sources.dataset.order = order;
    const focused = [...rows].find(([, b]) => b === document.activeElement)?.[0];
    const old = new Map(rows);
    sources.replaceChildren(); rows.clear();
    const titles = ['Playing now', 'Open but quiet', 'Whole computer', 'Line and mic inputs'];
    let group = -1;
    if (!byFile.size) sources.insertAdjacentHTML('beforeend', '<h2>Apps</h2><p>No app has opened a sound output yet. Start playing something and it will show up here.</p>');
    for (const item of items) {
      if (item.group !== group) {
        const title = document.createElement('h2');
        title.textContent = titles[group = item.group];
        sources.append(title);
      }
      // Reuse the button, so a click lands even as the list changes under it.
      const button = old.get(item.key) ?? document.createElement('button');
      button.textContent = item.label;
      button.append(document.createElement('b'));
      button.onclick = () => choose(item.pick);
      rows.set(item.key, button);
      sources.append(button);
    }
    if (focused) rows.get(focused)?.focus();
  }
  for (const item of items) {
    const button = rows.get(item.key)!;
    button.setAttribute('aria-pressed', String(item.key === chosen));
    button.classList.toggle('off', !!item.off);
    button.querySelector('b')!.style.transform = `scaleX(${Math.min(1, Math.sqrt(item.level ?? 0))})`;
  }
}

function say() {
  const name = !choice ? '' : choice.kind === 'all' ? 'Everything on this PC' : choice.name;
  pick.querySelector('span')!.textContent = name || 'Choose a sound source';
  const on = loaded(), hearing = !!worker && lane.quiet < 1;
  pick.classList.toggle('on', hearing);
  status.textContent = gone ? 'The capture program has stopped. Close this window and start the visualizer again.'
    : on.length ? on.map(d => d.trouble && d.entry!.title + ': ' + d.trouble).filter(Boolean).join(' ')
    : trouble ? trouble
    : !choice || hearing ? ''
    : !worker ? `Waiting for ${name}.`
    : lane.end < 5 ? ''
    : choice.kind === 'app' ? `Nothing heard from ${name} yet. If it plays through a DJ controller, pick the controller under inputs instead.`
    : `Nothing heard from ${name} yet.`;
}

let again = 0;
async function refresh() {
  clearTimeout(again);
  try {
    const found = await (await fetch('/sources')).json() as { apps: App[]; inputs: Input[] };
    apps = found.apps; lines = found.inputs; gone = false;
    for (const a of apps) if (a.peak > .0005) heardAt.set(a.file, performance.now());
    connect(); list();
  } catch { gone = true; }
  say();
  clearTimeout(again);
  again = window.setTimeout(refresh, sources.hidden ? 2000 : 250);
}

// ---- crate ---------------------------------------------------------------------------

const decks = [deck(1), deck(2)], bars = find<HTMLElement>('#decks');
function loaded() { return decks.filter(d => d.entry); }
let entries: Entry[] = [], extra: Entry[] = [];
const clock = (t: number) => Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0');

shelf.innerHTML = `
  <header><h2>Crate</h2><p></p><select id="genre-pick" aria-label="Genre"></select><button id="add">Add files</button><button id="folder">Open folder</button></header>
  <div class="cards"></div><input type="file" accept="audio/*" multiple hidden>`;
const cards = shelf.querySelector<HTMLElement>('.cards')!, note = shelf.querySelector('p')!;
const chooser = shelf.querySelector<HTMLInputElement>('input')!;
// Crate songs can be shown one tag at a time: their djgrab genre tags, and
// Crate\Genres\GENRE for the test songs.
const genrePick = shelf.querySelector<HTMLSelectElement>('#genre-pick')!;
genrePick.onchange = () => { localStorage.setItem('crate-genre', genrePick.value); showCards(); };
const inGenre = (e: Entry) => !genrePick.value || (genrePick.value === '-' ? !e.tags?.length : !!e.tags?.includes(genrePick.value));

async function play(entry: Entry, at: number) {
  const job = decks[at].load(entry);
  connect(); showDecks(); showCards(); say();
  await job;
  showDecks(); say();
}
/** Play the first song added, and keep them all in the Crate folder so they stay after a restart. */
function add(files: Iterable<File>) {
  const songs = [...files].filter(f => f.type.startsWith('audio/') || /\.(mp3|flac|wav|m4a|aac|ogg|opus)$/i.test(f.name));
  const found = songs.map(dropped);
  if (!found.length) return;
  extra = [...extra.filter(e => !found.some(f => f.id === e.id)), ...found];
  entries = [...entries.filter(e => !e.file), ...extra];
  void play(found[0], 0);
  void (async () => {
    let kept = 0;
    for (const f of songs) {
      const r = await fetch('/crate/' + encodeURIComponent(f.name), { method: 'POST', body: f }).catch(() => null);
      if (r?.ok) { kept++; extra = extra.filter(e => e.file !== f); }
    }
    // Saved songs now come from the folder, with their tags. The one playing keeps playing.
    if (kept) await readShelf();
  })();
}
function showGenres() {
  const count = new Map<string, number>();
  for (const e of entries) for (const t of e.tags ?? []) count.set(t, (count.get(t) ?? 0) + 1);
  genrePick.hidden = !count.size;
  const want = localStorage.getItem('crate-genre') ?? '';
  genrePick.replaceChildren(new Option(`All songs (${entries.length})`, ''), new Option(`Without a tag (${entries.filter(e => !e.tags?.length).length})`, '-'),
    ...[...count].sort((a, b) => a[0].localeCompare(b[0])).map(([g, n]) => new Option(`#${g} (${n})`, g)));
  genrePick.value = [...genrePick.options].some(o => o.value === want) ? want : '';
}
function showCards() {
  const list = entries.filter(inGenre);
  note.textContent = list.length ? list.length + (list.length === 1 ? ' song' : ' songs') : '';
  cards.replaceChildren(...list.map((entry, i) => {
    const card = document.createElement('article'), at = decks.findIndex(d => d.entry?.id === entry.id || (!entry.file && d.entry?.file?.name === entry.id));
    card.className = 'card' + (at < 0 ? '' : ' on');
    card.innerHTML = `<b></b><button class="song"><strong></strong><span></span></button><div class="tags"></div>`;
    card.querySelector('b')!.textContent = String(i + 1).padStart(2, '0');
    card.querySelector('strong')!.textContent = entry.title;
    card.querySelector('span')!.textContent = entry.artist;
    card.querySelector<HTMLButtonElement>('.song')!.onclick = () => void play(entry, 0);
    const tags = card.querySelector('.tags')!, key = entry.key ? camelot(entry.key) : null;
    const tag = (text: string, color = '') => {
      const el = document.createElement('i');
      el.textContent = text;
      if (color) { el.style.background = color; el.className = 'key'; el.title = entry.key; }
      tags.append(el);
    };
    for (const t of entry.tags ?? []) tag('#' + t);
    if (entry.bpm) tag(Math.round(entry.bpm * 10) / 10 + ' BPM');
    if (key) tag(key.code, key.color);
    if (at >= 0) tag('Playing');
    return card;
  }));
  if (!entries.length) cards.innerHTML = '<p>The crate is empty. Open the folder and put songs in it, or drop files on this window.</p>';
}
async function readShelf() {
  try { entries = [...await readCrate(), ...extra]; showGenres(); showCards(); }
  catch (err) { note.textContent = err instanceof Error ? err.message : String(err); }
}
find('#add').onclick = () => chooser.click();
chooser.onchange = () => { add(chooser.files!); chooser.value = ''; };
find('#folder').onclick = () => void fetch('/open-crate');
window.ondragover = e => e.preventDefault();
window.ondrop = e => { e.preventDefault(); add(e.dataTransfer!.files); };
// Coming back from the folder window shows what was put in it.
window.onfocus = () => { if (!shelf.hidden) void readShelf(); };

const strips = decks.map((d, at) => {
  const el = document.createElement('div');
  el.className = 'deck';
  el.innerHTML = `<button class="go" aria-label="Pause"></button><strong></strong><span></span><em></em>
    <input class="seek" type="range" min="0" max="1" step="any" aria-label="Position"><output></output>
    <input class="vol" type="range" min="0" max="1" step=".01" value=".8" aria-label="Volume"><button class="out" aria-label="Remove song">×</button>`;
  const part = <T extends HTMLElement = HTMLElement>(q: string) => el.querySelector<T>(q)!;
  const go = part('.go'), seek = part<HTMLInputElement>('.seek'), vol = part<HTMLInputElement>('.vol');
  go.onclick = () => { if (d.sound.paused) void d.sound.play(); else d.sound.pause(); };
  seek.oninput = () => { d.sound.currentTime = Math.min(seek.valueAsNumber * d.sound.duration, d.sound.duration - .5); };
  d.sound.volume = .8;
  vol.oninput = () => { d.sound.volume = vol.valueAsNumber; };
  part('.out').onclick = () => { d.eject(); settle(); };
  // Alone, a deck carries on through the crate.
  d.sound.onended = () => {
    const id = d.entry?.id ?? '';
    // A song added from a file has since been saved to the Crate under its own name.
    const saved = d.entry?.file?.name;
    const next = id.startsWith('usb:') ? usbList.next(id) : (list => list[list.findIndex(e => e.id === id || e.id === saved) + 1])(entries.filter(inGenre));
    if (next && loaded().length === 1) void play(next, at);
  };
  bars.append(el);
  return { el, go, seek, part };
});
function settle() { showDecks(); showCards(); usbList.refresh(); connect(); say(); }

// Live sound from a player such as Spotify: the song it says it is playing, in
// the same place as a crate song's title.
const nowStrip = document.createElement('div');
nowStrip.className = 'deck now';
nowStrip.hidden = true;
nowStrip.innerHTML = '<strong></strong><span></span>';
bars.append(nowStrip);
let nowAsked = 0;
async function nowPlaying() {
  clearTimeout(nowAsked);
  const from = address;
  let song: { title?: string; artist?: string } = {};
  if (from.startsWith('pid=') && !loaded().length) {
    song = await fetch('/playing?' + from).then(r => r.json()).catch(() => ({}));
  }
  const show = !!song.title && from === address && !loaded().length;
  nowStrip.hidden = !show;
  if (show) {
    nowStrip.querySelector('strong')!.textContent = song.title!;
    nowStrip.querySelector('span')!.textContent = song.artist ?? '';
  }
  nowAsked = window.setTimeout(nowPlaying, 1500);
}
void nowPlaying();
function showDecks() {
  const on = loaded();
  document.body.classList.toggle('two', on.length > 1);
  strips.forEach(({ el, part }, i) => {
    const { entry, lane } = decks[i];
    el.hidden = !entry;
    el.classList.toggle('ready', !!lane);
    if (!entry) return;
    part('strong').textContent = entry.title;
    part('span').textContent = entry.artist;
    part('em').textContent = entry.bpm ? Math.round(entry.bpm * 10) / 10 + ' BPM' : '';
  });
}
function tickDecks() {
  strips.forEach(({ el, go, seek, part }, i) => {
    const d = decks[i];
    if (!d.entry) return;
    const { sound } = d, label = sound.paused ? 'Play' : 'Pause';
    if (go.getAttribute('aria-label') !== label) { go.setAttribute('aria-label', label); el.classList.toggle('paused', sound.paused); }
    if (d.lane && !seek.matches(':active')) seek.value = String(sound.currentTime / sound.duration || 0);
    const text = d.trouble ? 'Can’t play' : d.lane ? clock(sound.currentTime) + ' / ' + clock(sound.duration) : 'Reading ' + Math.round(d.loading * 100) + '%';
    const out = part('output');
    if (out.textContent !== text) out.textContent = text;
  });
}
showDecks();

// ---- controls ------------------------------------------------------------------------

// A panel that closes fades out quickly first.
const fading = new WeakMap<HTMLElement, number>();
function open(box: HTMLElement, button: HTMLElement, show: boolean) {
  clearTimeout(fading.get(box));
  if (show || box.hidden) { box.classList.remove('closing'); box.hidden = !show; }
  else {
    box.classList.add('closing');
    fading.set(box, window.setTimeout(() => { box.hidden = true; box.classList.remove('closing'); }, 150));
  }
  button.setAttribute('aria-expanded', String(show));
  wake();
}
// With the mouse still, everything but the picture fades away, open panels
// included. Moving it or pressing a key brings it all back as it was.
let idle = 0;
function wake() {
  document.body.classList.remove('idle');
  clearTimeout(idle);
  idle = window.setTimeout(() => {
    // Stay while a slider is held, or while there is nothing to look at yet.
    if (document.querySelector('input:active') || !(choice || loaded().length)) wake();
    else document.body.classList.add('idle');
  }, 2500);
}
const fullScreen = () => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen());
const usbBox = find<HTMLElement>('#library'), usb = find('#usb');
const usbList = library(usbBox, (entry, lane) => void play(entry, Math.min(lane, decks[0].entry ? 1 : 0)), () => decks.map(d => d.entry?.id));
usb.onclick = () => { open(sources, pick, false); open(shelf, songs, false); open(usbBox, usb, usbBox.hidden); if (!usbBox.hidden) usbList.show(); };
pick.onclick = () => { open(usbBox, usb, false); open(shelf, songs, false); open(sources, pick, sources.hidden); if (!sources.hidden) void refresh(); };
songs.onclick = () => { open(sources, pick, false); open(usbBox, usb, false); open(shelf, songs, shelf.hidden); if (!shelf.hidden) void readShelf(); };
adjust.onclick = () => open(panel, adjust, panel.hidden);
find('#full').onclick = fullScreen;
const closeAll = () => { open(usbBox, usb, false); open(sources, pick, false); open(panel, adjust, false); open(shelf, songs, false); };
// A click anywhere outside the open panel closes it: on the picture, the song
// bars, or the gap around the panel. The buttons at the bottom open their own.
addEventListener('pointerdown', e => {
  const at = e.target as Element;
  if (at.closest?.('#library, #sources, #look, #crate, footer')) return;
  if ([usbBox, sources, panel, shelf].some(b => !b.hidden && !b.classList.contains('closing'))) closeAll();
}, true);
canvas.ondblclick = fullScreen;
// Browsers also report a move when the page changes under a still mouse.
let mouse = '';
// Where the pointer is, for the paused grains to move away from. NaN once it leaves the window.
let pointX = NaN, pointY = NaN;
window.onpointermove = e => {
  pointX = e.clientX; pointY = e.clientY;
  const at = e.screenX + ',' + e.screenY; if (at !== mouse) { mouse = at; wake(); }
};
document.documentElement.onpointerleave = () => { pointX = pointY = NaN; };
window.onpointerdown = window.onwheel = wake;
window.onkeydown = e => {
  wake();
  if (e.key === 'Escape') closeAll();
  else if (e.key === ' ' && loaded().length && !(e.target instanceof HTMLButtonElement)) {
    e.preventDefault();
    const on = loaded().filter(d => d.lane), stop = on.some(d => !d.sound.paused);
    for (const d of on) if (stop) d.sound.pause(); else void d.sound.play();
  }
  else if (e.key === 'F11') { e.preventDefault(); fullScreen(); }
  else if (e.key === 'F2') { e.preventDefault(); document.body.classList.toggle('bare'); }
  else if (e.key === 'f' && !e.ctrlKey) fullScreen();
};
document.onfullscreenchange = () => { find('#full').textContent = document.fullscreenElement ? 'Exit full screen' : 'Full screen'; };
open(sources, pick, !choice);
void refresh();
// The capture program closes when this connection does, so keep reading it.
void fetch('/alive').then(async r => {
  const reader = r.body!.getReader();
  while (!(await reader.read()).done);
}).catch(() => {});

// ---- drawing ----------------------------------------------------------------------------

const ink = inkLayer(), beads = beadField(1);
const blur = document.createElement('canvas'), soft = blur.getContext('2d')!;
const LATE = .012;   // stay this far behind the newest sound, so frames never run dry
let aspect = 0, span = 0;
type Field = typeof beads;
// The last song a deck showed. While the next one loads the deck keeps the screen, blank.
const lastLane = new WeakMap<Deck, NonNullable<Deck['lane']>>();
// The grains on screen when only one lane is onScreen. Another field taking its
// place picks them up where they are, so changing source never rescatters them.
let onScreen: Field | null = null;
function takeOver(field: Field) {
  if (onScreen && onScreen !== field && onScreen.width === field.width) {
    field.x.set(onScreen.x); field.y.set(onScreen.y); field.vx.set(onScreen.vx); field.vy.set(onScreen.vy); field.held.set(onScreen.held);
  }
  onScreen = field;
}
/** Tell a field where the pointer is over the lane drawn from `top` down `rows` pixels. */
function point(field: Field, top: number, rows: number, dt: number) {
  const y = 1 - 2 * (pointY / innerHeight * canvas.height - top) / rows;
  if (Math.abs(y) < 1.2) field.poke(pointX / innerWidth * field.width, y, dt);
  else field.poke(NaN, NaN);
}
function frame(ms: number) {
  requestAnimationFrame(frame);
  const wall = ms / 1000, dt = Math.min(.05, Math.max(0, wall - lastWall)) || 1 / 60;
  lastWall = wall;
  // At most 1440 lines. Grains are soft dots, so more would only cost time.
  const scale = Math.min(devicePixelRatio, 1440 / Math.max(1, innerHeight));
  const w = Math.max(2, Math.round(innerWidth * scale)), h = Math.max(2, Math.round(innerHeight * scale));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w; canvas.height = h;
    blur.width = Math.ceil(w / 5); blur.height = Math.ceil(h / 5);
  }
  g.globalCompositeOperation = 'source-over';
  g.fillStyle = '#04050a';
  g.fillRect(0, 0, w, h);
  followRisers(dt);
  const on = loaded(), set = settings(), edge = wallAt(set.feel.spread);
  if (on.length) tickDecks();
  // Until the first song has been read, the grains already on screen float on.
  if (on.some(d => d.lane || lastLane.has(d))) {
    const row = Math.floor(h / on.length);
    on.forEach((d, i) => drawDeck(d, dt, i * row, w, row, scale, set, on.length === 1));
    aspect = 0;
    return;
  }
  if (aspect !== w / h) { aspect = w / h; beads.reset(BEADS, aspect, edge); }
  takeOver(beads);
  point(beads, 0, h, dt);

  // Glide toward the newest sound instead of jumping to each packet.
  const target = lane.end - LATE, before = now;
  if (!(Math.abs(target - (now + dt)) < .25)) now = Math.max(0, target);
  else now = Math.min(lane.end, now + dt + (target - now - dt) * .06);
  const moved = now - before, playing = lane.end > 0 && lane.quiet < 1.5;
  const data = shape(lane.read(now, set.span, set.playhead, set.holdMs, set.length, set.clap), set, playing);
  const scroll = moved > 0 && moved < .25 && span === set.span ? moved / span * beads.width : 0;
  span = set.span;
  const fill = liveFill(data, lane.quiet < 1.5 ? lane.riser : 0, dt);
  beads.step(dt, scroll, data, { ...filled(set, fill), sweep: true }, playing);
  paint(beads, data, 0, w, h, beads.presence * beads.activity, set);
}
type Data = ReturnType<typeof lane.read> | ReturnType<NonNullable<Deck['lane']>['read']>;
/** Persistence at its ends: at 0 no shape forms, at 100 they all stand for good. */
function shape<T extends Data>(data: T, { form, keep }: Settings, playing: boolean): T {
  for (let b = 0; b < 4; b++) data.formation[b] = Math.max(data.formation[b] * form, playing ? keep : 0);
  data.voiced[0] *= form;
  data.slam *= 1 - keep;
  return data;
}

// Light spills a little way along the lane, so a quiet stretch next to a loud
// one fades into it and has no hard edge. Only what is drawn is changed.
const lit = new Uint8Array(2048 * 8), sums = new Float64Array(2049), smear = new Float32Array(2048);
const SPILL = 150;
function spill(strip: Uint8Array) {
  lit.set(strip.subarray(0, lit.length));
  for (const at of [0, 1, 2, 2048 * 4 + 3]) {
    for (let t = 0; t < 2048; t++) smear[t] = strip[at + t * 4];
    for (let pass = 0; pass < 2; pass++) {
      for (let t = 0; t < 2048; t++) sums[t + 1] = sums[t] + smear[t];
      for (let t = 0; t < 2048; t++) {
        const from = Math.max(0, t - SPILL), to = Math.min(2048, t + SPILL + 1);
        smear[t] = (sums[to] - sums[from]) / (to - from);
      }
    }
    for (let t = 0; t < 2048; t++) lit[at + t * 4] = Math.max(lit[at + t * 4], .35 * smear[t]);
  }
  return lit;
}
function paint(grains: typeof beads, data: Data, y: number, w: number, h: number, presence: number, set: Settings) {
  // How much red is going, eased so the middle doesn't flicker.
  cleared += (Math.min(1, Math.max(data.formation[0], 1.5 * data.now[0])) - cleared) * .2;
  ink.draw(w, h, grains.out, grains.visible, set.grain * Math.sqrt(w * h / 460800), presence, grains.activity, { strip: spill(data.strip), fraction: data.fraction, now: data.now, formation: data.formation }, set.middle > 0 ? cleared : 0, set.middle);
  if (blur.height !== Math.ceil(h / 5)) blur.height = Math.ceil(h / 5);
  g.save();
  g.beginPath(); g.rect(0, y, w, h); g.clip();
  g.globalCompositeOperation = 'lighter';
  soft.clearRect(0, 0, blur.width, blur.height);
  soft.drawImage(ink.canvas, 0, 0, blur.width, blur.height);
  g.globalAlpha = .16; g.filter = 'blur(9px)';
  g.drawImage(blur, 0, y, w, h);
  g.filter = 'none'; g.globalAlpha = 1;
  g.drawImage(ink.canvas, 0, y);
  g.restore();
}

/** Seconds the beat lines sit ahead of kicks they found themselves, so they read as on time. A song's stored beatgrid is drawn as it is. */
const LINE_LEAD = .03;
/** A line on every beat, stronger on the first of each bar. `left` is the time at the left edge. */
function beatLines(first: number, beat: number, left: number, wide: number, y: number, w: number, h: number, scale: number, lead = LINE_LEAD) {
  if (document.body.classList.contains('bare')) return;   // F2 shows the grains alone
  first -= lead;
  for (let b = Math.ceil((left - first) / beat); first + b * beat < left + wide; b++) {
    const bar = b % 4 === 0, x = Math.round((first + b * beat - left) / wide * w), tick = (bar ? 13 : 6) * scale;
    g.fillStyle = bar ? '#c9d0ff38' : '#c9d0ff14';
    g.fillRect(x, y, 1, h);
    g.fillStyle = bar ? '#e4ebffab' : '#dce5ff61';
    g.fillRect(x, y + h - tick, 1, tick);
  }
}

/** A song from the crate: drawn like the editor, with what is coming on the right. */
function drawDeck(d: Deck, dt: number, y: number, w: number, h: number, scale: number, set: Settings, alone: boolean) {
  const { sound } = d, wide = set.span;
  if (d.lane) lastLane.set(d, d.lane);
  // Between songs, once one has ended and while the next loads, the lane stays
  // blank, and the next song starts with fresh grains. A paused song keeps its
  // grains drifting.
  const lane = d.lane && !sound.ended ? d.lane : null;
  if (!lane) d.aspect = 0;
  if (lane) {
    const fresh = d.aspect !== w / h, playing = !!d.lane && !sound.paused && !sound.ended;
    if (fresh) d.beads.reset(BEADS, d.aspect = w / h, wallAt(set.feel.spread));
    if (alone) takeOver(d.beads);
    point(d.beads, y, h, dt);
    const then = d.now, target = d.lane ? sound.currentTime : then, ahead = then + (playing ? dt : 0);
    d.now = Math.abs(target - ahead) < .15 ? ahead + (target - ahead) * .06 : target;
    const moved = d.now - then;
    const data = shape(lane.read(d.now, wide * lane.bpm / 240, set.clap, set.holdMs, set.length), set, playing);
    if (!deckFill.has(d)) deckFill.set(d, fuller());
    const fill = deckFill.get(d)!(data, d.lane ? riserAt(d.lane.builds, sound.currentTime, d.lane.bar).progress : 0, dt);
    d.beads.step(dt, playing && !fresh && moved > 0 && moved < .25 && d.span === wide ? moved / wide * d.beads.width : 0, data, filled(set, fill), playing);
    d.span = wide;
    paint(d.beads, data, y, w, h, d.beads.presence, set);
    if (lane.first !== null) beatLines(lane.first, lane.beat, d.now - wide / 2, wide, y, w, h, scale, lane.stored ? 0 : LINE_LEAD);
  }
  if (document.body.classList.contains('bare')) return;   // F2 hides the playhead too
  if (y) { g.fillStyle = '#45495b'; g.fillRect(0, y, w, 1); }
  g.fillStyle = '#f5f6ff8c';
  g.fillRect(Math.round(w / 2 - scale / 2), y, Math.max(1, Math.round(scale)), h);
}
void document.fonts.ready.then(() => requestAnimationFrame(frame));
