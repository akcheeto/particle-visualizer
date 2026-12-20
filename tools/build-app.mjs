// Builds the standalone visualizer: one Windows program with its page inside.
//   npm run app   ->  dist-app/Particle Visualizer.exe
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keepVersion, makePage, pageHash } from './app-page.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..'), app = join(root, 'app');
const temp = join(root, '.tools', 'app'), out = join(root, 'dist-app', 'Particle Visualizer.exe');
const local = join(root, '.tools', 'zig', 'zig.exe'), zig = existsSync(local) ? local : 'zig';
mkdirSync(temp, { recursive: true });
mkdirSync(dirname(out), { recursive: true });

// Every build is kept, named by its commit, so Settings can switch between them.
const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' }).stdout.trim();
const { page: raw, files } = await makePage(app), commit = git('rev-parse', '--short', 'HEAD');
// Unsaved only if a file that went into the page has changes.
const unsaved = git('status', '--porcelain', '--', join(app, 'index.html'), join(app, 'app.css'), ...files.filter(f => existsSync(f))) !== '';
const subject = git('log', '-1', '--format=%s');
const page = keepVersion(join(root, 'dist-app', 'Versions'), raw, unsaved
  ? { id: `${commit}-${pageHash(raw)}`, title: 'Unsaved changes after: ' + subject, when: new Date().toISOString() }
  : { id: commit, title: subject, when: new Date(git('log', '-1', '--format=%cI')).toISOString() });
writeFileSync(join(temp, 'page.html'), page);
// Put version switching into every page the program serves, and after it any
// scripts of this machine's own from the gitignored private/ folder.
const own = join(root, 'private'), mine = existsSync(own) ? readdirSync(own).sort() : [];
const scripts = mine.filter(f => f.endsWith('.js')).map(f => readFileSync(join(own, f), 'utf8'));
writeFileSync(join(temp, 'versions.js'), [readFileSync(join(app, 'versions.js'), 'utf8'), ...scripts].join('\n;\n'));
// private/extras.c, if there, adds routes to the program's server (see capture.c).
const extras = mine.includes('extras.c') ? ['-DPV_EXTRAS="' + join(own, 'extras.c').replaceAll('\\', '/') + '"'] : [];
if (scripts.length || extras.length) console.log('With private additions:', mine.join(', '));
copyFileSync(join(app, 'app.ico'), join(temp, 'app.ico'));
writeFileSync(join(temp, 'app.rc'), 'APP ICON "app.ico"\nPAGE RCDATA "page.html"\nSWITCH RCDATA "versions.js"\n');

function run(...args) {
  const { status, error } = spawnSync(zig, args, { stdio: 'inherit', cwd: temp });
  if (error) throw error;
  if (status) process.exit(status);
}
const made = join(temp, 'made.exe');
run('rc', 'app.rc', 'app.res');
run('cc', '-target', 'x86_64-windows-gnu', '-O2', '-s', '-Wall', '-Wextra', ...extras, '-o', made, join(app, 'capture.c'), join(app, 'window.c'), join(app, 'playing.c'), 'app.res',
  ...['ws2_32', 'ole32', 'mmdevapi', 'version', 'shell32', 'advapi32', 'user32', 'gdi32', 'dwmapi', 'propsys'].map(l => '-l' + l), '-Wl,--subsystem,windows');
// A running program can't be overwritten but can be moved. An open window keeps
// the old version until it is closed.
for (const old of [join(temp, 'old.exe'), join(temp, 'older.exe')]) {
  try { rmSync(old, { force: true }); if (existsSync(out)) renameSync(out, old); break; } catch { /* still running */ }
}
renameSync(made, out);
console.log(`${out} (${(statSync(out).size / 1024).toFixed(0)} KB)`);
