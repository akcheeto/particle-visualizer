# Particle Visualizer

A live particle visualizer for Windows. It listens to the sound of any program,
such as Spotify, a browser or DJ software, or to an audio input, and turns it
into grains of sand: red for kicks and bass, blue for melody, purple for highs.

It is one small program with no installer. A C helper records the audio and
serves the page, and the page is shown in its own WebView2 window.

## Build

You need Windows 10 (2004 or later) or 11, Node 20+, and
[Zig](https://ziglang.org/download/) on your PATH (or at `.tools/zig/zig.exe`).

```
npm install
npm run app      # -> dist-app/Particle Visualizer.exe
npm test         # particle analysis and motion checks, on made-up tones
npm run check    # type check
```

## Use

Open `dist-app/Particle Visualizer.exe` and pick a program or input to listen to.
The visualizer also plays songs of its own:

- **Crate**: put music files in `dist-app/Crate`. A song whose stems (drums, bass,
  vocals, other) sit in `Crate/Stems` gets a sharper picture.
- **USB**: browse any music folder or drive, with genre tag filters.
- **Settings** are saved to `dist-app/Settings.json`. Every build is kept in
  `dist-app/Versions`, and Settings > Versions can switch between two of them
  (the V key flips) for A/B tests.

F11 toggles full screen and F2 hides the controls.

**Neural kicks** (Settings, live sound only) lets a small learned model decide
where each kick starts, in place of the hand-made detector, so the two can be
compared. The model is not part of this repository: the button appears when a
`KickModel.bin` sits next to the program (format in `app/neural-kick.ts`).

## Layout

- `app/` the program: `capture.c` (process loopback capture and the local
  server), `window.c` (the WebView2 window), `playing.c` (the song now playing,
  from the Windows media session), and the page (`main.ts`, live listening in
  `listen.ts`, live lanes, crate, USB library, risers, beat grid).
- `src/` the particle engine: `beads.ts` (the grains), `ink.ts` (drawing),
  `particle-lane.ts` and `spectrum.ts` (what a song's sound asks of the grains).
- `tools/` the build, the icon and the tests.

## License

MIT, see [LICENSE](LICENSE).
