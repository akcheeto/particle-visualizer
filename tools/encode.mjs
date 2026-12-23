// Reads songs ahead of time and saves what the visualizer needs from each one,
// so that it opens at once. Needs Node 22 and ffmpeg.
//   node tools/encode.mjs LIST OUT [--part K/N]
// LIST has a song a line: the hash of its sound (songHash in
// app/mac/songs.swift), a tab, and its file. After another tab it may have a
// .pvis file with kicks found in the song's drums alone (KICK in app/saved.ts),
// which then take the place of those heard in the finished song. OUT gets HASH[0..2]/HASH.pvis for
// each. A song that is there already and up to date is left alone, so it can be
// stopped and started again. What other programs put in a file is kept.
import { spawn } from 'node:child_process';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, open, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const RATE = 48000, LONGEST = 20 * 60;
const [list, out, ...rest] = process.argv.slice(2), here = dirname(fileURLToPath(import.meta.url));
const [part, parts] = (rest[rest.indexOf('--part') + 1] ?? '0/1').split('/').map(Number);
if (!list || !out || !(part < parts)) { console.error('node tools/encode.mjs LIST OUT [--part K/N]'); process.exit(2); }

// The page's own worker does the measuring. It is bundled the first
// time. With the bundle beside it, this file runs without the rest of the repo.
const heard = [];
globalThis.self = { postMessage: data => { if (typeof data !== 'number') heard.shift()?.(data); } };
const bundled = join(here, 'encoder.bundle.mjs');
if (!existsSync(bundled)) {
  const { build } = await import('esbuild');
  await build({ entryPoints: [join(here, 'encoder.ts')], bundle: true, outfile: bundled, format: 'esm', platform: 'node' });
}
const { kicksIn, outdated, VERSIONS } = await import(pathToFileURL(bundled));
const measure = job => new Promise(resolve => { heard.push(resolve); globalThis.self.onmessage({ data: job }); });

async function decode(file) {
  // ffmpeg looks at what comes after a WAV's sound first, and refuses the file
  // if it is broken there. Read from a pipe, it never gets to that.
  const from = await open(file), start = (await from.read(Buffer.alloc(4), 0, 4, 0)).buffer.toString('latin1');
  await from.close();
  const piped = start === 'RIFF';
  return new Promise((resolve, reject) => {
    const ff = spawn('ffmpeg', ['-v', 'error', '-i', piped ? 'pipe:0' : file, '-map', '0:a:0', '-t', String(LONGEST + 1), '-ac', '2', '-ar', String(RATE), '-f', 'f32le', '-'], { stdio: [piped ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    if (piped) pipeline(createReadStream(file), ff.stdin).catch(() => {});   // ffmpeg may stop before the end
    const blocks = [];
    let trouble = '';
    ff.stdout.on('data', b => blocks.push(b));
    ff.stderr.on('data', b => { trouble += b; });
    ff.on('error', reject);
    ff.on('close', code => {
      const all = Buffer.concat(blocks), frames = Math.floor(all.length / 8);
      if (!frames) return reject(Error(trouble.trim().split('\n')[0] || 'ffmpeg ended with ' + code));
      const both = new Float32Array(all.buffer.slice(all.byteOffset, all.byteOffset + frames * 8)), l = new Float32Array(frames), r = new Float32Array(frames);
      for (let i = 0; i < frames; i++) { l[i] = both[2 * i]; r[i] = both[2 * i + 1]; }
      resolve({ l, r, seconds: frames / RATE });
    });
  });
}

const bytes = file => readFile(file).then(b => b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
/** The kicks to put in. Files made before 2026-12-22 have their version at byte 24. */
async function drumKicks(file) {
  const data = await bytes(file), kicks = await kicksIn(data);
  if (!kicks) throw Error('no kicks in ' + file);
  return { ...kicks, version: kicks.version || new DataView(data).getUint16(24, true) };
}

const songs = (await readFile(list, 'utf8')).split('\n').filter(Boolean).map(line => line.split('\t'));
const mine = [...new Map(songs.map(song => [song[0], song])).values()].filter((_, i) => i % parts === part);
let made = 0, there = 0, failed = 0;
for (const [hash, file, drums] of mine) {
  const to = join(out, hash.slice(0, 2), hash + '.pvis');
  try {
    const old = await bytes(to).catch(() => null), kicks = drums ? await drumKicks(drums) : null;
    const newer = kicks && ((old && await kicksIn(old))?.version ?? 0) < kicks.version;
    if (old && !outdated(old).length && !newer) { there++; continue; }
    const { l, r, seconds } = await decode(file);
    if (seconds > LONGEST) throw Error('longer than 20 minutes');
    if (newer && Math.abs(kicks.levels.length / 250 - seconds) > 1) throw Error('the kicks are from another version of the song');
    const sounds = await measure({ l, r, rising: true }), m = await measure({ l, r, stem: null });
    const fresh = { heard: { spectrum: { drums: m.spectrum, bass: new Uint8Array(0), vocals: m.tune, other: m.rest }, drumWave: m.drumWave, claps: m.claps }, sounds, seconds };
    const packed = Buffer.from(await measure({ fresh, hash, old, kicks: newer ? kicks : null }));
    await mkdir(dirname(to), { recursive: true });
    await writeFile(to + '.part', packed);
    await rename(to + '.part', to);
    if (++made % 10 === 0) console.log(`${part}/${parts}: ${made + there + failed} of ${mine.length}`);
  } catch (err) { failed++; console.log(`${hash}: ${err.message}`); }
}
console.log(`${part}/${parts}: made ${made}, there already ${there}, failed ${failed}, versions ${JSON.stringify(VERSIONS)}`);
