// The visualizer's page as one HTML file, script and style inside, and the
// copies of it kept in dist-app/Versions for switching between builds.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'vite';

/** The page, and the source files that went into it. */
export async function makePage(app) {
  const { output } = await build({
    configFile: false, root: app, logLevel: 'warn',
    build: { write: false, target: 'es2022', assetsInlineLimit: () => true, cssCodeSplit: false, modulePreload: false },
  });
  const text = file => typeof file.source === 'string' ? file.source : Buffer.from(file.source).toString();
  const scripts = output.filter(f => f.type === 'chunk'), style = output.find(f => f.fileName.endsWith('.css'));
  const html = output.find(f => f.fileName === 'index.html');
  if (scripts.length !== 1 || !style || !html) throw Error('Expected one script, one stylesheet and one page.');
  const page = text(html)
    .replace(/<link rel="stylesheet"[^>]*>/, () => '<style>' + text(style) + '</style>')
    .replace(/\s*<script type="module"[^>]*><\/script>/, '')
    .replace('</body>', () => '<script type="module">' + scripts[0].code.replaceAll('</script', '<\\/script') + '</script>\n</body>');
  if (/(src|href)="\/assets/.test(page)) throw Error('The page still points at a separate file.');
  const files = scripts[0].moduleIds.concat(html.fileName).filter(f => !f.includes('node_modules') && !f.startsWith('\0')).map(f => f.split('?')[0]);
  return { page, files: [...new Set(files)] };
}

export const pageHash = page => createHash('sha1').update(page).digest('hex').slice(0, 6);

/** Name the page and keep a copy in Versions. Returns the page with its name inside. */
export function keepVersion(versionsDir, page, { id, title, when }) {
  // A build that changed nothing on the page keeps the name it already has.
  const listed = existsSync(join(versionsDir, 'versions.json')) ? JSON.parse(readFileSync(join(versionsDir, 'versions.json'), 'utf8')) : [];
  for (const v of listed) {
    const file = join(versionsDir, v.id + '.html');
    if (!existsSync(file)) continue;
    const saved = readFileSync(file, 'utf8');
    if (saved.replace(/\n {4}<meta name="visualizer-version" content="[^"]*">/, '') === page) return saved;
  }
  const named = page.replace('<head>', () => `<head>\n    <meta name="visualizer-version" content="${id}">`);
  mkdirSync(versionsDir, { recursive: true });
  writeFileSync(join(versionsDir, id + '.html'), named);
  const listFile = join(versionsDir, 'versions.json');
  let list = [];
  try { list = JSON.parse(readFileSync(listFile, 'utf8')); } catch { /* first one */ }
  list = list.filter(v => v.id !== id && existsSync(join(versionsDir, v.id + '.html')));
  list.push({ id, title, when });
  list.sort((a, b) => String(a.when).localeCompare(String(b.when)));
  writeFileSync(listFile + '.new', JSON.stringify(list, null, 1));
  renameSync(listFile + '.new', listFile);
  return named;
}
