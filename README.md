# Particle Visualizer

A live particle visualizer for Windows and Mac. It listens to the sound of any program,
such as Spotify, a browser or DJ software, or to an audio input, and turns it
into grains of sand: red for kicks and bass, blue for melody, purple for highs.

It is one small program with no installer. A helper, in C on Windows and Swift on
the Mac, records the audio and serves the page, and the page is shown in the
program's own window.

## Build for Windows

You need Windows 10 (2004 or later) or 11, Node 20+, and
[Zig](https://ziglang.org/download/) on your PATH (or at `.tools/zig/zig.exe`).

```
npm install
npm run app      # -> dist-app/Particle Visualizer.exe
npm test         # particle analysis and motion checks, on made-up tones
npm run check    # type check
```

## Build for the Mac

You need macOS 14.4 or later, Node 20+, and Xcode's command line tools.

```
npm install
npm run mac      # -> dist-app/Particle Vis.app, and a zip of it
```

The first time it listens to a program, macOS asks whether it may record system
audio. The build is not notarized by Apple. A Mac that downloads the zip opens
it only after a click on Open Anyway in System Settings, under Privacy & Security.

## Use

Open `dist-app/Particle Visualizer.exe` and pick a program or input to listen to.
The visualizer also plays songs of its own:

- **Crate**: put music files in `dist-app/Crate`. A song whose stems (drums, bass,
  vocals, other) sit in `Crate/Stems` gets a sharper picture.
- **USB**: browse any music folder or drive, with genre tag filters.
- **Settings** are saved to `dist-app/Settings.json`. Every build is kept in
  `dist-app/Versions`, and Settings > Versions can switch between two of them
  (the V key flips) for A/B tests.

F or F11 toggles full screen and F2 hides the controls.

On the Mac the app is called Particle Vis, and keeps its Crate, settings, versions
and songs already read in `~/Library/Application Support/Particle Vis`. The USB
button also lists the Music folder, and goes to a stick when one is put in. The
stick is only ever read.

## Songs read ahead of time

On the Mac, a song is measured the first time it is opened, which takes some
seconds, and what was found is saved, so that it opens at once from then on. The
format is described in `app/saved.ts`. Each part of a file has its own version, so
a newer app only has to look at the first bytes to know what to make again.

A whole library can be read ahead, on any computer with Node 22 and ffmpeg:

```
npm run encode -- LIST OUT      # LIST: a song's hash, a tab and its file on each line
```

To use the result, put its folder in `Song libraries.txt` in the app's own folder.
It can also be on another computer, as `host:/folder`, if `ssh host` works there
without a password.

## Layout

- `app/mac/` the Mac program: `main.swift` (the window), `server.swift` (the local
  server), `sound.swift` (recording, through Core Audio process taps), `songs.swift`
  and `tags.swift`.
- `app/` the Windows program: `capture.c` (process loopback capture and the local
  server), `window.c` (the WebView2 window), `playing.c` (the song now playing,
  from the Windows media session), and the page (`main.ts`, live listening in
  `listen.ts`, live lanes, crate, USB library, risers, beat grid).
- `src/` the particle engine: `beads.ts` (the grains), `ink.ts` (drawing),
  `particle-lane.ts` and `spectrum.ts` (what a song's sound asks of the grains).
- `tools/` the builds, the icons, the song encoder and the tests.

## License

MIT, see [LICENSE](LICENSE).
