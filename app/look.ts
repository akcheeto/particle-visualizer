// How the sliders and the sound become the picture. It knows nothing of the
// window, so other pages that show a song can use the same functions.
import { laneData, smooth, type Heard } from '../src/particle-lane';
import type { Clip, Song } from '../src/model';

// Every slider starts at nothing and ends well past the normal look. The
// defaults are the look ak picked on 2026-12-22.
export const DEFAULTS = {
  energy: 194, persistence: 36, vertical: 121, horizontal: 65, explode: 0, zoom: 49, red: 174, blue: 18, purple: 46,
  pull: 100, kickLength: 272, release: 100, clap: 100, amount: 93, grain: 40, spread: 85, playhead: 79,
  fullness: 84, middle: 0,
};
export type Knob = keyof typeof DEFAULTS;

/** The sliders in the units the lanes and grains use. `part` reads a slider, 1 for 100%. */
export function settings(part: (id: Knob) => number) {
  const stay = part('persistence'), energy = part('energy');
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
export type Settings = ReturnType<typeof settings>;

// A held melody fills the screen, even where the track itself is thin: a
// voice, more so the higher it sings, a lead synth that hangs on, and a
// build-up. More blue and purple grains come out while it lasts.
//   fill = 0.7 * note * (0.4 + 0.6 * height) + 2.5 * max(0, held - 0.7) + build
// note is how strongly clear notes sound, sung or played (0 to 1), height where its pitch sits
// among the song's recent notes (0 lowest, 1 highest), held the mid range
// averaged over the last second or two (0 to 1), build how far a build-up has got.
export function fuller() {
  let held = 0, fill = 0;
  return (data: Pick<Data, 'now' | 'voiced' | 'note'>, build: number, dt: number) => {
    const ease = (from: number, to: number, up: number, down: number) => from + (to - from) * (1 - Math.exp(-dt / (to > from ? up : down)));
    held = ease(held, data.now[1], .5, 2);
    const note = data.note ?? data.voiced[0], height = Math.max(data.note === null ? 0 : 2 / 3, (data.voiced[1] + 1) / 2);
    const want = Math.min(1, .7 * note * (.4 + .6 * height) + 2.5 * Math.max(0, held - .7) + build);
    return fill = ease(fill, want, .5, 1.5);
  };
}
/** How many grains of each color a lane shows, with the melody filling it out. `melody` asks for blue of its own, and blue grows by up to `most`. */
export function filled(set: Settings, fill: number, melody = 0, most = 1.5) {
  const more = fill * set.fullness;
  return { ...set.feel, keep: set.keep, blue: Math.min(1, set.feel.blue * (1 + most * Math.max(more, melody))), purple: Math.min(1, set.feel.purple * (1 + .8 * more)) };
}

export interface Data { now: Float32Array; formation: Float32Array; voiced: Float32Array; note: number | null; slam: number; strip: Uint8Array; fraction: number }
/** Persistence at its ends: at 0 no shape forms, at 100 they all stand for good. */
export function shape<T extends Data>(data: T, { form, keep }: Settings, playing: boolean): T {
  for (let b = 0; b < 4; b++) data.formation[b] = Math.max(data.formation[b] * form, playing ? keep : 0);
  data.voiced[0] *= form;
  if (data.note !== null) data.note *= form;
  data.slam *= 1 - keep;
  return data;
}

// Light spills a little way along the lane, so a quiet stretch next to a loud
// one fades into it and has no hard edge. Only what is drawn is changed.
const lit = new Uint8Array(2048 * 8), sums = new Float64Array(2049), smear = new Float32Array(2048);
const SPILL = 150;
export function spill(strip: Uint8Array) {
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

/**
 * How far blue and purple have made way in the middle, 0 to 1. Only kicks ask
 * for it, not held bass. It comes quickly and goes slowly, so it doesn't flicker.
 */
export function centerFade() {
  let cleared = 0;
  return (kick: number, dt: number) => {
    const to = Math.min(1, kick);
    return cleared += (to - cleared) * (1 - Math.exp(-dt / (to > cleared ? .15 : 2)));
  };
}

/** A finished song as one long clip. The lane code thinks in beats, and beat zero may sit anywhere. */
export function songLane(heard: Heard, seconds: number, bpm = 120, first = 0) {
  const song = { bpm, beats: 1e6, firstBeat: first } as Song;
  const clip: Clip = { song: 0, start: 0, inBeat: -first * bpm / 60, len: seconds * bpm / 60,
    lanes: {}, loops: [], echoBeats: 1, bpm, grid: [{ b: 0, t: first }] };
  return laneData(clip, song, heard);
}
