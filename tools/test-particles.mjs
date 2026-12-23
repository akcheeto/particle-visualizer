// Run with node tools/test-particles.mjs. Vite resolves the same modules as the player.
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const app = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
try {
  const { analyzeSpectrum, SPECTRUM_HZ, SPECTRUM_STRIDE } = await app.ssrLoadModule('/src/spectrum.ts');
  const { laneData } = await app.ssrLoadModule('/src/particle-lane.ts');
  const { beadField, wallAt, BEAD_FLOATS } = await app.ssrLoadModule('/src/beads.ts');
  const rate = 48000;
  function synth(hz, decay, drums = true) {
    const x = Float32Array.from({ length: rate }, (_, i) => {
      const t = i / rate - .2;
      return t < 0 ? 0 : .8 * Math.sin(2 * Math.PI * hz * t) * Math.exp(-t / decay);
    });
    return analyzeSpectrum(x, x, rate, drums);
  }
  const empty = new Uint8Array(SPECTRUM_HZ * SPECTRUM_STRIDE);
  const clip = { start: 0, inBeat: 0, len: 24, bpm: 120, grid: [], lanes: {}, loops: [] };
  const { DRUM_WAVE_HZ } = await app.ssrLoadModule('/src/audio.ts');
  const drumWave = Int16Array.from({ length: DRUM_WAVE_HZ }, (_, i) => {
    const t = (i + .5) / DRUM_WAVE_HZ - .2;
    return t < 0 ? 0 : 22000 * Math.sin(2 * Math.PI * 65 * t) * Math.exp(-t / .16);
  });
  function lane(drums, bass = empty, edits = {}, vocals = empty, other = empty) {
    return laneData({ ...clip, ...edits }, { bpm: 120, firstBeat: 0, beats: 24 },
      { drumWave, spectrum: { drums, bass, vocals, other } });
  }
  const kick = synth(65, .16);
  const pulse = lane(kick);

  // Analysis. Sample at the playhead: the centered texture element is exact
  // for integer multiples of the one-bar display step.
  const centre = 2048 * 4 + 1024 * 4;
  function excursion(fn, time, length) {
    const { strip } = fn(time, 1, 1, 160, length);
    return strip[centre] - strip[centre + 1];
  }
  assert.ok(excursion(pulse, .212, 1) > 120 && excursion(pulse, .236, 1) < -120, 'both polarities survive');
  assert.ok(excursion(pulse, .236, 2) > 0, 'stretch changes visual phase without moving the attack');
  assert.equal(excursion(pulse, .19, 2), 0, 'no stretched wave before a kick');
  assert.equal(excursion(lane(kick, empty, { lanes: { low: [{ b: 0, v: 0 }] } }), .204, 1), 0, 'bass kill hides trace');
  const frozen = structuredClone(pulse(.225, 4));
  assert.equal(pulse(.18, 4).hit[0], 0, 'no kick before the onset');
  assert.ok(pulse(.225, 4).hit[0] > .5, 'the kick registers as it lands');
  assert.equal(pulse(.7, 4).hit[0], 0, 'an isolated kick ends');
  assert.deepEqual(frozen, pulse(.225, 4), 'the analysis of a moment never depends on what was read before');

  // One playhead controls all the visible kick cycles on this track.
  const sounding = (fn, time, hold = 160) => fn(time, 1, 1, hold).formation[0];
  const ahead = pulse(.1, 1).strip.subarray(2048 * 4);
  assert.ok(ahead.some((v, i) => i % 4 < 2 && v > 100), 'an upcoming kick is already on the belt');
  assert.equal(sounding(pulse, .1), 0, 'no kick pulls before the first beat');
  assert.ok(sounding(pulse, .215) < .5, 'the pull comes on over a few frames');
  assert.ok(sounding(pulse, .3) > .99, 'then holds');
  assert.ok(sounding(pulse, .4) > .99, 'through the crush and the hold after it');
  assert.equal(sounding(pulse, .68), 0, 'and is handed back to the beads');
  assert.ok(sounding(pulse, .68, 400) > .99, 'hold control changes the time in focus');
  for (const zoom of [.25, .5, 1, 8]) {
    const phrase = lane(empty, synth(480, .04, false));
    assert.ok(phrase(.88, zoom, 1, 800).formation[1] > .9, 'persistence survives zooming past a trigger');
    assert.equal(phrase(.88, zoom, 1, 0).formation[1], 0, 'short persistence releases the mid contour');
  }

  const bass = lane(empty, synth(65, .4, false))(.4, 4);
  assert.equal(bass.hit[0], 0, 'bass alone does not trigger');
  assert.ok(bass.resonance[0] > bass.resonance[2], 'sustained bass stirs the low current between kicks');
  for (const edits of [{ muted: true }, { lanes: { drums: [{ b: 0, v: 0 }] } }]) {
    const { hit, resonance, strip } = lane(kick, empty, edits)(.36, 4);
    assert.ok([hit, resonance, strip].every(a => !a.some(Boolean)), 'mute suppresses color and pull');
  }
  assert.equal(lane(kick, empty, { muted: true })(.36, 4).presence, 0, 'a muted track is not present');
  {
    // Colours keep the real proportions of the mix, and each answers to its own range.
    const scaled = (x, by) => x.map(v => v * by), highs = synth(6000, .4, false), mids = synth(700, .4, false), lows = synth(65, .4, false);
    const red1 = lane(empty, lows, {}, empty, highs)(.3, 4).now[0], red2 = lane(empty, scaled(lows, .3), {}, empty, highs)(.3, 4).now[0];
    assert.ok(red2 < .5 * red1, 'less bass in the mix means less red');
    const tune = lane(empty, empty, {}, empty, mids), hats = lane(empty, empty, {}, empty, highs);
    assert.ok(tune(.3, 4).now[1] > .5 && tune(.3, 4).now[1] > 2 * tune(.3, 4).now[2], 'a tune lights blue');
    assert.ok(hats(.3, 4).now[2] > .5 && hats(.3, 4).now[1] < .2, 'highs light purple and not blue');
    assert.equal(lane(synth(700, .4))(.3, 4).now[1], 0, 'drums leave blue alone');
    assert.ok(tune(.15, 4).now.every(v => v === 0), 'nothing lights before it sounds');
  }
  // A kick under a rolling bass has no quiet before it, only a knock and a climb.
  {
    const x = new Float32Array(rate * 4), beats = [1, 1.4, 1.8, 2.2, 2.6, 3, 3.4];
    for (let i = 0; i < x.length; i++) x[i] = .22 * Math.sin(2 * Math.PI * 50 * i / rate);
    for (const at of beats) for (let i = 0; i < .25 * rate; i++) {
      const t = i / rate;
      x[Math.round(at * rate) + i] += .5 * Math.sin(2 * Math.PI * 60 * t) * Math.exp(-t / .12) + .5 * Math.sin(2 * Math.PI * 900 * t) * Math.exp(-t / .006);
    }
    const bed = analyzeSpectrum(x, x, rate, true), level = t => bed[Math.round(t * SPECTRUM_HZ) * SPECTRUM_STRIDE + 3];
    assert.ok(beats.every(t => level(t + .016) > 100), 'kicks over a rolling bass are all found');
    const c = new Float32Array(rate);
    for (let i = 0; i < .1 * rate; i++) c[Math.round(.3 * rate) + i] = (.5 * Math.sin(2 * Math.PI * 1200 * i / rate) + .2 * Math.sin(2 * Math.PI * 170 * i / rate)) * Math.exp(-i / rate / .03);
    const snap = analyzeSpectrum(c, c, rate, true);
    assert.ok(snap.every((v, i) => i % SPECTRUM_STRIDE !== 3 || v === 0), 'a clap is not a kick');
  }
  const snare = lane(synth(1700, .045));
  const [red, blue, purple] = snare(.23, 4).hit;
  assert.ok(red < .25 && blue > .75 && purple > .75, 'a snare is a mid and high hit');
  assert.ok(snare(.36, 4).hit[1] < .1, 'and a short one');
  const loop = lane(kick, empty, { loops: [{ at: 0, len: 1, dur: 4 }] });
  assert.ok(loop(.725, 4).hit[0] > .5, 'repeated beat uses the original drum attack');

  // Motion. Play the lane at 60 fps the way the preview does.
  const feel = { spread: 1, pull: 1, release: 1, flow: 1, red: 1, blue: 1, purple: 1, energy: 1 };
  const dt = 1 / 60, bars = 2;
  function play(fn, until, settings = feel, field = beadField(1), from = 0, zoom = bars) {
    if (!field.count) field.reset(3600, 1280 / 360, wallAt(1));
    for (let t = from + dt; t < until + 1e-9; t += dt) {
      const data = fn(t, zoom);
      field.step(dt, dt / data.span * field.width, data, settings);
    }
    return field;
  }
  const mean = values => values.reduce((sum, v) => sum + v, 0) / values.length;
  const ids = (f, test) => { const list = []; for (let i = 0; i < f.count; i++) if (test(i)) list.push(i); return list; };
  const onScreen = (f, i) => f.x[i] > 0 && f.x[i] < f.width;

  const reds = f => ids(f, i => f.band[i] === 0 && onScreen(f, i));
  const height = (f, list = reds(f)) => mean(list.map(i => Math.abs(f.y[i])));
  const speed = (f, list = reds(f)) => mean(list.map(i => Math.hypot(f.vx[i], f.vy[i])));
  assert.equal(pulse(.19, bars).slam, 0, 'nothing is drawn in before the kick');
  assert.ok(pulse(.2 + .03, bars).slam > .99, 'the hit is immediate');
  assert.equal(pulse(.2 + .25, bars).slam, 0, 'and brief');

  // How far each grain is from the nearest point of the recorded waveform.
  // `play` stops at the last whole frame before `until`.
  const lastFrame = until => { let t = 0; while (t + dt < until + 1e-9) t += dt; return t; };
  // Kicks come in small at the right of the lane.
  const taper = at => { const u = Math.max(0, Math.min(1, (1 - at) / .36)); return .3 + .7 * u * u * (3 - 2 * u); };
  const offWave = (f, until) => {
    const { strip, fraction } = pulse(lastFrame(until), 1), texels = 2046 / f.width, row = 2048 * 4;
    const far = new Map();
    for (const i of reds(f)) {
      const at = Math.round(f.x[i] * texels + 1 + fraction);
      let best = Infinity;
      for (let j = Math.max(0, at - 90); j <= Math.min(2047, at + 90); j++) {
        if (strip[row + j * 4 + 2] < 20) continue;
        const wave = (strip[row + j * 4] - strip[row + j * 4 + 1]) * .78 / 255 * taper((j - 1) / 2046);
        best = Math.min(best, Math.hypot((j - 1 - fraction) / texels - f.x[i], wave - f.y[i]));
      }
      if (best < Infinity) far.set(i, best);
    }
    return far;
  };
  // One bar across the lane, where a cycle is wide enough to see.
  const close = (until, settings = feel) => play(pulse, until, settings, beadField(1), 0, 1);
  const before = close(.19), landing = close(.2 + .06), formed = close(.2 + .3), washed = close(.2 + 1.1);
  const was = offWave(before, .19), now = offWave(formed, .2 + .3), under = [...now.keys()].filter(i => was.has(i));
  const middle = list => list.sort((a, b) => a - b)[list.length >> 1];
  assert.ok(under.length > 100, 'there are grains around the kick');
  assert.ok(speed(landing, under) > 1.8 * speed(before, under), 'a kick speeds the red grains up');
  assert.ok(middle(under.map(i => now.get(i))) < .6 * middle(under.map(i => was.get(i))), 'toward its waveform');
  for (const [name, from] of [['above', i => before.y[i] > .3], ['below', i => before.y[i] < -.3], ['inside', i => Math.abs(before.y[i]) < .15]]) {
    const side = under.filter(from);
    assert.ok(side.length > 10 && mean(side.map(i => now.get(i))) < mean(side.map(i => was.get(i))), `from ${name}`);
  }
  // It is a drift of sand along the waveform and not a drawn line.
  const spots = under.map(i => now.get(i)).sort((a, b) => a - b);
  assert.ok(spots[Math.floor(spots.length * .25)] > .004, 'loosely');
  assert.ok(Math.max(...formed.held) > .6 && mean([...now.keys()].map(i => washed.held[i])) < .1, 'then it lets go of them');
  const later = offWave(washed, .2 + 1.1);
  if (later.size) assert.ok(middle([...later.values()]) > 1.3 * middle([...now.values()]), 'and they wash apart');
  const slow = close(.2 + .6, { ...feel, release: 3 }), quick = close(.2 + .6, { ...feel, release: .25 });
  assert.ok(mean([...now.keys()].map(i => slow.held[i])) > mean([...now.keys()].map(i => quick.held[i])) + .05, 'release control stretches the letting go');
  // As it lets go they push off from each other, as hard as the slider says.
  const still = close(.2 + .62, { ...feel, burst: 0 }), normal = close(.2 + .62), hard = close(.2 + .62, { ...feel, burst: 3 });
  assert.ok(speed(hard, under) > speed(normal, under) && speed(normal, under) > speed(still, under), 'kick explosion sets how hard');
  assert.deepEqual(play(pulse, .6).out, play(pulse, .6).out, 'the same playback always moves the beads the same way');

  // Red feels no push from the other colours, so their currents can't carry it.
  {
    const only = play(pulse, .6, { ...feel, blue: 0, purple: 0 }), all = play(pulse, .6);
    const same = reds(all);
    assert.ok(mean(same.map(i => Math.hypot(all.x[i] - only.x[i], all.y[i] - only.y[i]))) < 1e-5, 'blue and purple leave red alone');
  }
  const apart = f => {
    // Distance from each grain to its nearest neighbour of the same kind, in grain spacings.
    const list = reds(f), unit = Math.sqrt(2 * f.width / f.count);
    return mean(list.filter((_, n) => n % 5 === 0).map(i => {
      let best = Infinity;
      for (const j of list) if (j !== i) best = Math.min(best, (f.x[i] - f.x[j]) ** 2 + (f.y[i] - f.y[j]) ** 2);
      return Math.sqrt(best) / unit;
    }));
  };
  assert.ok(apart(play(quietBass(), 2)) > 1.1 * apart(play(quietBass(), 2, { ...feel, energy: 0 })), 'grains at rest keep their distance from each other');
  function quietBass() { return lane(empty, synth(65, .4, false)); }

  // Colour controls change the number of grains. At every density, the
  // renderer receives the red vertices last, above the other two layers.
  const layers = beadField(3);
  layers.reset(1000, 1280 / 360, wallAt(1));
  const show = (red, blue, purple) => {
    layers.step(dt, 0, pulse(.35, bars), { ...feel, red, blue, purple });
    const counts = [0, 0, 0];
    for (let i = 0; i < layers.visible; i++) {
      const b = layers.out[i * BEAD_FLOATS + 4];
      if (counts[0]) assert.equal(b, 0, 'red is always on top');
      counts[b]++;
    }
    return counts;
  };
  assert.deepEqual(show(.95, .48, .72), [380, 144, 216]);
  assert.deepEqual(show(1, 0, .5), [400, 0, 150]);
  assert.deepEqual(show(0, 0, 0), [0, 0, 0]);
  assert.deepEqual(show(0, 1, 0), [0, 300, 0]);
  // More or fewer grains on demand. The ones already there stay put.
  {
    const f = beadField(3); f.reset(1000, 1280 / 360, wallAt(1));
    f.step(dt, 0, pulse(.35, bars), feel);
    const x = f.x.slice(0, 1000), shown = f.visible;
    f.step(1e-6, 0, pulse(.35, bars), { ...feel, amount: 3 });
    assert.equal(f.visible, 3 * shown, 'three times the grains');
    assert.ok(x.every((v, i) => Math.abs(v - f.x[i]) < 1e-3), 'without moving the others');
    f.step(dt, 0, pulse(.35, bars), { ...feel, amount: .5 });
    assert.equal(f.visible, shown / 2, 'or half');
    f.step(dt, 0, pulse(.35, bars), { ...feel, amount: 0 });
    assert.equal(f.visible, 0, 'or none');
    f.step(dt, 0, pulse(.35, bars), feel);
    assert.equal(f.visible, shown, 'and back');
  }
  // Nothing shakes: each grain is drawn where it is, and its path is smooth.
  {
    const f = play(pulse, .4), bends = [], path = [f.y.slice()];
    for (let i = 0; i < f.visible; i++) {
      // Blue shows the sound right where it is. Red may have trailed off to the left of a kick, but never to the right or far.
      const o = i * BEAD_FLOATS, ahead = f.out[o + 7] - f.out[o];
      if (f.out[o + 4] === 1) assert.equal(ahead, 0);
      if (f.out[o + 4] === 0) assert.ok(ahead > -1e-6 && ahead < .131, 'red stays near its kick');
    }
    for (let n = 1; n < 3; n++) { f.step(1 / 240, 0, pulse(.4, bars), feel); path.push(f.y.slice()); }
    for (let i = 0; i < f.count; i++) bends.push(Math.abs(path[0][i] - 2 * path[1][i] + path[2][i]));
    assert.ok(middle(bends) < .001, 'grains move smoothly');
  }
  // A kick after a silence thins out to its left. One that follows another keeps its place, so kicks in a row stay one line.
  {
    const trailed = (joined, live = false) => {
      const f = beadField(3); f.reset(live ? 18000 : 3000, 1280 / 360, wallAt(1));
      for (let k = 0; k < 60; k++) {
        const data = structuredClone(pulse(.35, bars));
        if (joined) for (let o = 2048 * 4; o < 2048 * 8; o += 4) data.strip[o + 2] = 200;
        // Live, nothing has been heard yet a little way right of the present.
        if (live) { data.playhead = .6; for (let o = 2048 * 4 + 1500 * 4; o < 2048 * 8; o += 4) data.strip[o + 2] = 0; }
        f.step(dt, 0, data, feel);
      }
      const red = Array.from({ length: f.visible }, (_, k) => k * BEAD_FLOATS).filter(o => f.out[o + 4] === 0);
      if (!live) return red.filter(o => f.out[o + 7] - f.out[o] > .01).length;
      // How many of the grains in a stretch before the end still show the kick.
      const end = 1499 / 2046, lit = (from, to) => { const all = red.filter(o => end - f.out[o] > from && end - f.out[o] < to); return all.filter(o => f.out[o + 7] < end).length / all.length; };
      return [lit(.002, .02), lit(.02, .05), lit(.14, .2)];
    };
    assert.ok(trailed(false) > 50, 'a lone kick trails off: ' + trailed(false));
    assert.equal(trailed(true), 0, 'a kick in a row does not');
    const [last, before, whole] = trailed(true, true);
    assert.ok(last < .4 && before > last + .1 && before < .9 && whole === 1, `live, a kick thins out toward the end of what was heard: ${[last, before, whole]}`);
  }
  // Purple drifts left and winds up and down whatever the sliders say.
  {
    const fixed = { ...feel, vertical: 0, horizontal: 0, energy: 0, flow: 0 }, a = play(pulse, .5, fixed), b = play(pulse, .8, fixed);
    const same = ids(a, i => a.band[i] === 2 && onScreen(a, i) && onScreen(b, i) && Math.abs(a.x[i] - b.x[i]) < 1);
    assert.ok(mean(same.map(i => a.x[i] - b.x[i])) > .03 && mean(same.map(i => Math.abs(a.y[i] - b.y[i]))) > .02, 'purple grains flow with every movement slider at 0');
    const still = ids(a, i => a.band[i] === 1 && Math.abs(a.x[i] - b.x[i]) < 1);
    assert.ok(still.every(i => Math.abs(a.y[i] - b.y[i]) < 1e-6), 'and the others hold their height');
  }

  // On pause the grains coast down to a slow drift. They never stop dead.
  {
    const f = play(pulse, .5), held = pulse(.5, bars), pace = () => {
      const x = f.x.slice(), y = f.y.slice();
      f.step(dt, 0, held, feel, false);
      return mean(ids(f, i => Math.abs(f.x[i] - x[i]) < .5).map(i => Math.hypot(f.x[i] - x[i], f.y[i] - y[i]))) / dt;
    };
    const first = pace();
    for (let i = 0; i < 2.5 / dt; i++) f.step(dt, 0, held, feel, false);
    const later = pace();
    assert.ok(later < .5 * first && later > 0, 'pausing coasts down to a drift');
  }

  // A second attack reaches both past and upcoming copies of the same kick.
  const copies = play(loop, .95);
  const pulled = [0, 0, 0];
  for (let i = 0; i < copies.count; i++) {
    const t = .95 + (copies.x[i] / copies.width - .5) * 4;
    const beat = Math.floor(t / .5);
    if (copies.band[i] === 0 && copies.held[i] > .6 && beat >= 0 && beat < 3) pulled[beat]++;
  }
  assert.ok(pulled.every(n => n > 25), 'all visible kick copies gather together on one hit');
  const stopped = loop(.95, bars);
  copies.step(dt, 0, stopped, feel, false);
  assert.ok(copies.activity > .7 && copies.activity < 1, 'pausing starts a fade');
  // The pull fades over a few tenths of a second, so grains drift on instead of dropping.
  for (let i = 0; i < 105; i++) copies.step(dt, 0, stopped, feel, false);
  assert.ok(copies.activity < .005 && Math.max(...copies.held) < .005, 'frozen kick loses its light and attraction');
  for (let i = 0; i < 38; i++) copies.step(dt, 0, stopped, feel, true);
  assert.ok(Math.max(...copies.held) > .6, 'resuming restores the response');

  // Each band answers a rise in its own sound, then lets go even if the
  // sound carries on. A steady tone or a wash of hats is one trigger, not a
  // hold that never ends.
  const drives = (fn, t) => [...fn(t, bars).formation];
  const subTone = lane(empty, synth(38, 1, false)), highTone = lane(empty, synth(9000, 2, false)), midTone = lane(empty, synth(480, 2, false));
  // Each range moves its own grains: the tune and the highs as currents, a
  // held bass note by drawing the red in.
  const silent = lane(empty, empty), run = (fn, b, until = .9) => {
    const f = play(fn, until), list = ids(f, i => f.band[i] === b && onScreen(f, i));
    return { flow: -mean(list.map(i => f.vx[i])), height: height(f, list) };
  };
  for (const [name, fn, b] of [['mids', midTone, 1], ['highs', highTone, 2]]) {
    const on = run(fn, b), off = run(silent, b);
    assert.ok(on.flow > off.flow + .15, `${name} carry their grains along (${off.flow.toFixed(2)} to ${on.flow.toFixed(2)})`);
    assert.ok(on.height > .6 * off.height && on.height < 1.4 * off.height, 'without pressing them into a shape');
  }
  assert.ok(Math.abs(run(midTone, 2).flow - run(silent, 2).flow) < .1 && Math.abs(run(highTone, 1).flow - run(silent, 1).flow) < .1, 'and only their own');
  const beneath = fn => { const f = play(fn, .7); return height(f, ids(f, i => { const t = .7 + (f.x[i] / f.width - .5) * 4; return f.band[i] === 0 && t > .25 && t < .95; })); };
  assert.ok(beneath(subTone) < .92 * beneath(silent), `a bass note draws red in (${beneath(silent).toFixed(2)} to ${beneath(subTone).toFixed(2)})`);
  assert.ok(drives(highTone, .3)[2] > .9, 'the start of a high sound is a trigger');
  assert.equal(drives(highTone, .8)[2], 0, 'the same sound still going half a second later is not');
  assert.ok(highTone(.8, bars).strip[1024 * 4 + 2] > 60, 'though it is still sounding');
  assert.ok(highTone(.3, bars, 1, 600).formation[2] > .9 && highTone(.75, bars, 1, 600).formation[2] > .9, 'persistence holds a trigger longer');
  const hats = (() => {
    const x = new Float32Array(rate);
    for (const at of [.2, .45, .7]) for (let i = 0; i < .04 * rate; i++) x[Math.round(at * rate) + i] += .5 * Math.sin(2 * Math.PI * 9000 * i / rate) * Math.exp(-i / rate / .012);
    return lane(empty, analyzeSpectrum(x, x, rate, false));
  })();
  assert.ok(drives(hats, .22)[2] > .8 && drives(hats, .47)[2] > .8 && drives(hats, .72)[2] > .8, 'every hat in a row is its own trigger');

  // A voice has a pitch. It is a current for the blue grains, and a higher
  // note swings their path wider.
  const sing = notes => {
    const x = new Float32Array(rate);
    for (const [from, to, hz] of notes) for (let i = Math.round(from * rate), phase = 0; i < to * rate; i++) {
      phase += 2 * Math.PI * hz / rate;
      const edge = Math.min(1, (i / rate - from) / .02, (to - i / rate) / .02);
      for (let h = 1; h <= 6; h++) x[i] += .12 * edge * Math.sin(h * phase) / h;
    }
    return analyzeSpectrum(x, x, rate, false, true);
  };
  const melody = sing([[.2, .5, 150], [.55, .9, 400]]);
  const frame = t => melody[Math.round(t * SPECTRUM_HZ) * SPECTRUM_STRIDE + 5];
  assert.equal(frame(.1), 0, 'silence has no pitch');
  assert.ok(frame(.35) > 0 && frame(.75) > frame(.35) + 60, 'a higher note reads as a higher pitch');
  assert.equal(synth(480, .55, false)[Math.round(.3 * SPECTRUM_HZ) * SPECTRUM_STRIDE + 5], 0, 'only the vocal stem is tracked');
  const voice = lane(empty, empty, {}, melody);
  assert.ok(voice(.4, bars).voiced[0] > .9 && voice(.4, bars).voiced[1] < -.3, 'the low note sits in the lower half of this voice');
  assert.ok(voice(.8, bars).voiced[1] > .3, 'and the high note in the upper half');
  assert.equal(voice(.15, bars).voiced[0], 0, 'no voice before the first word');
  const carried = fn => { const f = play(fn, .88), list = ids(f, i => { const t = .88 + (f.x[i] / f.width - .5) * 4; return f.band[i] === 1 && t > .3 && t < .88; }); return -mean(list.map(i => f.vx[i])); };
  assert.ok(carried(voice) > carried(silent) + .3, `a voice pulls the blue grains along (${carried(silent).toFixed(2)} to ${carried(voice).toFixed(2)})`);

  const phrase = synth(480, .55, false).map(v => v * .15);
  // Both beside the same louder passage, or each would be scaled to itself.
  const louder = new Uint8Array(phrase.length);
  for (let j = Math.round(.93 * SPECTRUM_HZ); j < SPECTRUM_HZ; j++) louder[j * SPECTRUM_STRIDE + 1] = Math.min(255, 4 * Math.max(...phrase));
  const sung = lane(empty, louder, {}, phrase);
  const played = lane(empty, louder, {}, empty, phrase);
  const muted = lane(empty, louder, { lanes: { vocals: [{ b: 0, v: 0 }] } }, phrase, phrase);
  assert.ok(sung(.3, bars).strip[1024 * 4 + 1] > 1.5 * played(.3, bars).strip[1024 * 4 + 1], 'vocals get a stronger blue response');
  const without = muted(.3, bars).strip.slice(), alone = played(.3, bars).strip;
  assert.ok(without.every((v, i) => Math.abs(v - alone[i]) <= 4), 'vocal kill leaves other mids intact');

  // Free beads keep moving, each its own way, and stay in the lane.
  const quiet = quietBass();
  const drift = play(quiet, 2);
  const start = drift.y.slice(0, drift.count);
  const paused = quiet(2, bars);
  for (let i = 0; i < 60; i++) drift.step(dt, 0, paused, feel, false);
  let moved = 0, agree = 0, pairs = 0;
  for (let i = 0; i < drift.count; i++) {
    moved += Math.abs(drift.y[i] - start[i]);
    assert.ok(Math.abs(drift.y[i]) < 1.02, 'beads stay inside the lane');
  }
  assert.ok(moved / drift.count > .03, 'beads keep drifting while the track is paused');
  for (let i = 0; i < drift.count; i += 3) for (let j = i + 1; j < drift.count; j++) {
    const dx = drift.x[i] - drift.x[j], dy = drift.y[i] - drift.y[j];
    if (dx * dx + dy * dy > .006) continue;
    const dot = drift.vx[i] * drift.vx[j] + drift.vy[i] * drift.vy[j];
    agree += dot / (Math.hypot(drift.vx[i], drift.vy[i]) * Math.hypot(drift.vx[j], drift.vy[j]) + 1e-9);
    pairs++;
  }
  assert.ok(pairs > 200 && agree / pairs < .7, 'neighbouring beads are not locked to one path');
  // A pause keeps the picture that was on screen, and the grains drift on.
  {
    const f = beadField(3), still = { ...feel, still: true }; f.reset(3600, 1280 / 360, wallAt(1));
    const light = () => { const o = new Map(); for (let k = 0; k < f.visible; k++) o.set(k, [f.out[k * BEAD_FLOATS + 2], f.out[k * BEAD_FLOATS + 7]]); return o; };
    for (let k = 0; k < 2; k++) f.step(dt, 0, pulse(.3, bars), still, false);
    assert.ok(f.shown < .01, 'before anything has played there is nothing to keep');
    for (let k = 0; k < 60; k++) f.step(dt, .01, pulse(.3, bars), still);
    const was = light(), from = f.out.slice(), lit = f.shown;
    for (let k = 0; k < 180; k++) f.step(dt, 0, pulse(.3, bars), still, false);
    let most = 0, moved = 0; for (const [k, v] of light()) { most = Math.max(most, Math.abs(v[0] - was.get(k)[0]), Math.abs(v[1] - was.get(k)[1])); moved += Math.abs(f.out[k * BEAD_FLOATS] - from[k * BEAD_FLOATS]) > .001; }
    assert.ok(most < .05 && f.shown === lit, 'paused, every grain keeps its light: ' + most);
    assert.ok(moved > f.visible / 2, 'and still drifts');
    // It is an idle animation, not a still: seconds into the pause the grains are still on their way.
    const here = f.out.slice(); for (let k = 0; k < 60; k++) f.step(dt, 0, pulse(.3, bars), still, false);
    for (const b of [0, 1, 2]) {
      const far = Array.from({ length: f.visible }, (_, k) => k * BEAD_FLOATS).filter(o => Math.round(f.out[o + 4]) === b)
        .map(o => Math.hypot((f.out[o] - here[o]) * f.width, f.out[o + 1] - here[o + 1])).sort((p, q) => p - q);
      if (process.env.SHOW) console.log('band', b, 'moved in the 4th second, median', far[far.length >> 1]);
      assert.ok(far[far.length >> 1] > .02, 'paused, the grains keep flowing: ' + far[far.length >> 1]);
    }
    let jump = 0; for (let k = 0; k < 60; k++) {
      const a = light(), at = f.out.slice(); f.step(dt, 0, pulse(.3, bars), still);
      // A grain that left one side and came in at the other moves anyway, paused or not.
      if (k < 20) for (const [i, v] of light()) if (Math.abs(f.out[i * BEAD_FLOATS] - at[i * BEAD_FLOATS]) < .5) jump = Math.max(jump, Math.abs(v[1] - a.get(i)[1]));
    }
    assert.ok(jump < .08, 'played again, the light goes back a little at a time: ' + jump);
    const blue = Array.from({ length: f.visible }, (_, k) => k).filter(k => Math.round(f.out[k * BEAD_FLOATS + 4]) !== 2);
    // A red one may have trailed off to the left of its kick.
    assert.ok(blue.every(k => { const o = k * BEAD_FLOATS, ahead = f.out[o + 7] - f.out[o]; return f.out[o + 4] < .5 ? ahead > -1e-6 && ahead < .131 : ahead === 0; }), 'until each grain answers to its own place again');
  }
  console.log('Particle analysis and motion checks passed.');
} finally {
  await app.close();
}
