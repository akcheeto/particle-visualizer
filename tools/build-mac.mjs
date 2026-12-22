// Builds the Mac app, with its page inside. Run it on a Mac with Xcode's
// command line tools.
//   npm run mac   ->  dist-app/Particle Vis.app and dist-app/Particle-Vis-mac.zip
// It is signed with the first certificate found, or none ("ad hoc"). Set SIGN
// to use another. macOS remembers what the app may record by its certificate,
// so without one it asks again after every build.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makePage, pageHash } from './app-page.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..'), app = join(root, 'app'), mac = join(app, 'mac');
const out = join(root, 'dist-app', 'Particle Vis.app'), inside = join(out, 'Contents'), temp = join(root, '.tools', 'mac');
const VERSION = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const read = (command, ...args) => spawnSync(command, args, { cwd: root, encoding: 'utf8' }).stdout?.trim() ?? '';
function run(command, ...args) {
  const { status, error } = spawnSync(command, args, { stdio: 'inherit' });
  if (error) throw error;
  if (status) process.exit(status);
}

const { page, files } = await makePage(app), commit = read('git', 'rev-parse', '--short', 'HEAD'), subject = read('git', 'log', '-1', '--format=%s');
const unsaved = read('git', 'status', '--porcelain', '--', join(app, 'index.html'), join(app, 'app.css'), ...files.filter(f => f.startsWith(root))) !== '';
const id = unsaved ? `${commit}-${pageHash(page)}` : commit;
rmSync(out, { recursive: true, force: true });
rmSync(temp, { recursive: true, force: true });
for (const folder of [join(inside, 'MacOS'), join(inside, 'Resources'), temp]) mkdirSync(folder, { recursive: true });
writeFileSync(join(inside, 'Resources', 'page.html'), page.replace('<head>', () => `<head>\n    <meta name="visualizer-version" content="${id}">`));
writeFileSync(join(inside, 'Resources', 'version.json'), JSON.stringify({ id, title: unsaved ? 'Unsaved changes after: ' + subject : subject,
  when: new Date(unsaved ? Date.now() : read('git', 'log', '-1', '--format=%cI')).toISOString() }));
copyFileSync(join(app, 'versions.js'), join(inside, 'Resources', 'versions.js'));
run('iconutil', '-c', 'icns', '-o', join(inside, 'Resources', 'app.icns'), join(mac, 'app.iconset'));

const swift = readdirSync(mac).filter(f => f.endsWith('.swift')).map(f => join(mac, f)), made = [];
for (const chip of ['arm64', 'x86_64']) {
  made.push(join(temp, chip));
  run('swiftc', '-O', '-swift-version', '5', '-target', chip + '-apple-macos14.4', '-o', made.at(-1), ...swift);
}
run('lipo', '-create', '-output', join(inside, 'MacOS', 'Particle Vis'), ...made);
writeFileSync(join(inside, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Particle Vis</string>
  <key>CFBundleIdentifier</key><string>io.github.akcheeto.particle-vis</string>
  <key>CFBundleExecutable</key><string>Particle Vis</string>
  <key>CFBundleIconFile</key><string>app</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${VERSION}</string>
  <key>CFBundleVersion</key><string>${read('git', 'rev-list', '--count', 'HEAD')}</string>
  <key>LSMinimumSystemVersion</key><string>14.4</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.music</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>CFBundleDocumentTypes</key><array><dict>
    <key>CFBundleTypeName</key><string>Song</string>
    <key>CFBundleTypeRole</key><string>Viewer</string>
    <key>LSHandlerRank</key><string>None</string>
    <key>LSItemContentTypes</key><array><string>public.audio</string></array>
  </dict></array>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
  <key>NSAudioCaptureUsageDescription</key><string>Particle Vis turns the sound your Mac is playing into particles. It never keeps the sound or sends it anywhere.</string>
  <key>NSMicrophoneUsageDescription</key><string>Particle Vis turns the input you pick into particles. It never keeps the sound or sends it anywhere.</string>
  <key>NSRemovableVolumesUsageDescription</key><string>Particle Vis reads the songs on your USB stick. It never writes to it.</string>
</dict>
</plist>
`);
const signer = process.env.SIGN || read('security', 'find-identity', '-v', '-p', 'codesigning').match(/\b[0-9A-F]{40}\b/)?.[0] || '-';
run('codesign', '--force', '--sign', signer, out);
run('codesign', '--verify', '--strict', out);
const zip = join(root, 'dist-app', 'Particle-Vis-mac.zip');
rmSync(zip, { force: true });
run('ditto', '-c', '-k', '--keepParent', out, zip);
console.log(`${out} (${signer === '-' ? 'no certificate' : 'signed'}, ${id})\n${zip}`);
