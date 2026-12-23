import type { laneData } from './particle-lane';

// Grains suspended in moving water, like sand in the ocean. Every grain
// carries its own position and velocity from one step to the next, and nothing
// is ever put in its place. Sound only makes currents and pulls, and a grain
// answers them at its own pace, against drag.
//
// Lengths are in half lane heights: y runs from -1 to 1 and x from 0 to
// `width`. Velocities are relative to the scrolling arrangement.

/** `playhead` is how far across the lane the present is. The middle, unless given. */
type Lane = ReturnType<ReturnType<typeof laneData>> & { playhead?: number };
export interface Feel {
  spread: number; pull: number; release: number; flow: number; energy: number;
  red: number; blue: number; purple: number;
  /** How freely grains move up and down, and sideways. 0 holds them still, 1 is normal, more is wilder. */
  vertical?: number; horizontal?: number;
  /** 0..1: how far the lane settles into a standing waveform instead of letting go between hits. */
  keep?: number;
  /** How hard the grains a kick gathered push apart when it lets go. 0 not at all, 1 is normal. */
  burst?: number;
  /** Blue and purple grains fade as they come and go. Without it they are there or not from one step to the next. */
  fade?: boolean;
  /** A pause keeps the picture: every grain stays as bright as it was and drifts on. Without it they all even out to one dim level. */
  still?: boolean;
  /** How many grains there are, against the number `reset` was given. Up to MOST. */
  amount?: number;
  /** Hold the kicks while the bass plays, and once it stops let them go from the playhead leftward. */
  sweep?: boolean;
}

/** The usual number of grains in a lane that fills the screen, and the most the amount can multiply it by. */
export const BEADS = 18000, MOST = 3;
export const MAX_BEADS = BEADS * MOST;
export const BEAD_FLOATS = 8;
const MARGIN = .35;   // room to enter and leave beyond the lane edges
const CELL = .125;    // flow grid spacing
const ROWS = Math.round(2 / CELL) + 1;
const STRIP_ROW = 2048 * 4;
const SUBSTEPS_HZ = 110;

// Three independent currents. Low, mid and high beads each mostly ride their
// own: slow wide rolls for the bass, quick small eddies for the highs.
const CURRENT_SIZE = [.52, .8, 1.22];    // cycles per half height
const CURRENT_RATE = [.085, .14, .23];   // how fast each one reshapes itself
const CURRENT_NORM = [.8, .575, .417];   // scales each to an RMS speed of about 1
const DRIFT = .8;                        // resting speed, half heights per second
const BLAST = 14;                        // how hard a full clap shoves a light bead
const PRESSURE = .016;                   // how firmly a crowd of beads spreads itself out
const OPPOSE = 1.3;                      // strength of the push between two close grains
const PULL = 130;                         // how hard a kick accelerates red grains toward its waveform
const REACH = .55;                       // how far off that pull has fallen to half
const REPEL = 22;                        // how hard they push apart as it lets go
const DISSOLVE = .25;                    // the part of the lane, from its left edge, where kicks come apart
const CEILING = 1.05;                    // just outside the window's top and bottom edges, so grains turn back out of sight
const RIPPLE = 1.4;                      // how fast purple waves leave the centre, against the belt's speed
const RING = 34;                         // how hard the ring from a clap shoves a purple grain outward
const SWELL = .2;                        // speed of the slow swell everything floats in
const TWIST = [0, 1.5, 2.1];             // how tightly the two winding paths of blue and purple turn, radians per half height
const TURN = [0, -.22, .35];             // how fast those paths themselves turn, radians per second
const STREAM = [0, 1.5, 1.1];            // speed of the current along them when their sound is loud
const LEAN = 1.1;                        // how strongly a path draws grains in: a lean, never a hold
const PATH = .34;                        // how wide a path is
const RETURN = 5;                        // how firmly the water drifts back from the top and bottom
const GLIDE = .55;                       // how fast purple grains drift left, against the belt's speed
const WIND = .75;                        // how far that drift follows the winding path, and the least purple moves at any slider setting
const POKE = .22;                        // how far around the mouse grains feel it, in half heights
const TRAIL = .13, GAP = .05;            // how far a kick after a silence thins out to the left, and how long a silence that is, in lanes
const SHOVE = 40;                        // how hard the mouse pushes them away
const FADE = .25;                        // seconds a blue or purple grain takes to come or go, when they fade
const NODE = 10;                         // floats per grid node: three currents, then the crowding push for red and for the rest

function lcg(seed: number) {
  let n = seed >>> 0;
  const next = () => (n = (Math.imul(1664525, n) + 1013904223) >>> 0) / 4294967296;
  return Object.assign(next, { mark: () => n, rewind: (to: number) => { n = to; } });
}

function gradientNoise(seed: number) {
  const next = lcg(seed);
  const p = new Uint8Array(512);
  for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    const swap = p[i]; p[i] = p[j]; p[j] = swap;
  }
  for (let i = 0; i < 256; i++) p[i + 256] = p[i];
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const dot = (hash: number, x: number, y: number, z: number) => {
    const h = hash & 15;
    const u = h < 8 ? x : y, v = h < 4 ? y : h === 12 || h === 14 ? x : z;
    return ((h & 1) ? -u : u) + ((h & 2) ? -v : v);
  };
  return (x: number, y: number, z: number) => {
    const fx = Math.floor(x), fy = Math.floor(y), fz = Math.floor(z);
    const X = fx & 255, Y = fy & 255, Z = fz & 255;
    x -= fx; y -= fy; z -= fz;
    const u = fade(x), v = fade(y), w = fade(z);
    const a = p[X] + Y, aa = p[a] + Z, ab = p[a + 1] + Z;
    const b = p[X + 1] + Y, ba = p[b] + Z, bb = p[b + 1] + Z;
    const x00 = dot(p[aa], x, y, z), x10 = dot(p[ba], x - 1, y, z);
    const x01 = dot(p[ab], x, y - 1, z), x11 = dot(p[bb], x - 1, y - 1, z);
    const y00 = dot(p[aa + 1], x, y, z - 1), y10 = dot(p[ba + 1], x - 1, y, z - 1);
    const y01 = dot(p[ab + 1], x, y - 1, z - 1), y11 = dot(p[bb + 1], x - 1, y - 1, z - 1);
    const near = x00 + u * (x10 - x00), far = x01 + u * (x11 - x01);
    const near1 = y00 + u * (y10 - y00), far1 = y01 + u * (y11 - y01);
    const front = near + v * (far - near), back = near1 + v * (far1 - near1);
    return front + w * (back - front);
  };
}

/** Where the lane's soft walls sit for a spread setting. */
export const wallAt = (spread: number) => Math.max(.2, Math.min(1.2, .2 + .62 * spread));

export function beadField(seed: number) {
  const rand = lcg(seed * 7919 + 1907);
  const redRand = lcg(seed * 4099 + 71);   // of its own, so the other colours never change where red comes in
  const noise = gradientNoise(seed * 31 + 5);
  const x = new Float32Array(MAX_BEADS), y = new Float32Array(MAX_BEADS);
  const vx = new Float32Array(MAX_BEADS), vy = new Float32Array(MAX_BEADS);
  // `grip` is how much of a kick's pull a grain still feels. `held` is how much it is part of what that drew.
  const held = new Float32Array(MAX_BEADS), grip = new Float32Array(MAX_BEADS);
  const rings: { at: number; push: number }[] = [];
  let ringSpeed = 0, sinceRing = 1, lastClap = 0, middle = 0, head = .5;
  /** Where along the lane's recording a purple grain takes its sound from: the farther out, the longer ago. */
  const heardAt = (far: number) => Math.max(0, head - far / (RIPPLE * width));
  // What makes one bead unlike its neighbours. None of this changes later.
  const band = new Uint8Array(MAX_BEADS);
  const ride = new Float32Array(MAX_BEADS * 3);  // how much of each current it feels
  const pace = new Float32Array(MAX_BEADS), settle = new Float32Array(MAX_BEADS);
  const attack = new Float32Array(MAX_BEADS), linger = new Float32Array(MAX_BEADS);
  // Let go by the front that runs left once the bass stops: they forget the kick quickly.
  const swept = new Uint8Array(MAX_BEADS);
  const offX = new Float32Array(MAX_BEADS), offY = new Float32Array(MAX_BEADS), lag = new Float32Array(MAX_BEADS);
  const affinity = new Float32Array(MAX_BEADS), lightness = new Float32Array(MAX_BEADS);
  const border = new Float32Array(MAX_BEADS), wayX = new Float32Array(MAX_BEADS), wayY = new Float32Array(MAX_BEADS);
  // How far up a wave a grain heads when it comes from beyond it. Without this they would all pile up on the crests.
  const depth = new Float32Array(MAX_BEADS);
  const appearance = new Float32Array(MAX_BEADS * BEAD_FLOATS);
  const out = new Float32Array(MAX_BEADS * BEAD_FLOATS);
  const order = new Uint16Array(MAX_BEADS);
  // Where in the sound each grain took its light from when the music paused, and
  // how much of a kick it was. `live` is how far it has gone back to its own place since.
  const lightAt = new Float32Array(MAX_BEADS), heldAt = new Float32Array(MAX_BEADS);
  let live = 1, shown = 0, paused = false;
  let visible = 0;
  const density = [-1, -1, -1];
  // How much of each grain is there, and whether that is being kept.
  const there = new Float32Array(MAX_BEADS);
  let fading = false, fresh = true;
  const bands = [0, 1, 2, 0, 1, 2, 0, 1, 2, 0];
  for (let i = 0; i < MAX_BEADS; i++) {
    const b = band[i] = bands[i % 10];
    const mass = rand() ** 1.7;
    for (let k = 0; k < 3; k++) ride[i * 3 + k] = k === b ? .75 + .4 * rand() : .95 * (rand() - .5);
    pace[i] = [.7, .85, 1.1][b] + [.6, .6, .85][b] * rand();
    settle[i] = [.3, .19, .1][b] + [.42, .26, .16][b] * mass;
    attack[i] = .016 + .06 * mass + .02 * rand();
    linger[i] = .06 + .32 * rand() ** 2 + .08 * mass;
    // Drawn to a waveform, each grain makes for its own spot a little off it,
    // so what gathers is a loose drift of sand and never a drawn line.
    const bell = Math.sqrt(-2 * Math.log(1 - rand())) * (.026 + .02 * mass), toward = 6.2832 * rand();
    offX[i] = .45 * bell * Math.cos(toward); offY[i] = bell * Math.sin(toward);
    lag[i] = .06 * rand();
    const stray = rand() < .2;
    affinity[i] = stray ? .14 : .76 + .24 * rand();
    lightness[i] = 1 / (.55 + mass);
    // Every grain has its own idea of where the lane ends. Most turn back
    // early and a few wander out to the border, so the field thins toward
    // its edges with no line where it stops.
    border[i] = .84 + .2 * rand() ** 2;
    // Which way a grain leans when it pushes off from its neighbours.
    const way = 6.2832 * rand();
    wayX[i] = Math.cos(way); wayY[i] = Math.sin(way);
    depth[i] = .12 + .88 * rand();
    const o = i * BEAD_FLOATS;
    appearance[o + 3] = [3.1, 2.9, 2.7][b] + [3.3, 2.8, 2.5][b] * mass;
    appearance[o + 4] = b;
    appearance[o + 5] = .5 + .45 * rand();
    appearance[o + 6] = rand() > .9 ? .5 + .5 * rand() : 0;
  }

  // How far into the left quarter a grain stays on a kick before it drops off.
  // How far left of its place in the sound each red grain floats, and how far it may.
  const drift = new Float32Array(MAX_BEADS), astray = Float32Array.from({ length: MAX_BEADS }, (_, i) => ((i * .7548776662) % 1) ** 1.5);
  const hardy = Float32Array.from({ length: MAX_BEADS }, (_, i) => (i * .6180339887) % 1);
  const start = rand.mark();
  let count = 0, width = 1, columns = 0, base = 0, amount = 1;
  let life = 0, travelled = 0, origin = 0;
  const stir = new Float32Array(3), blast = new Float32Array(3);
  // How much of each range is sounding now, eased.
  const alive = new Float32Array(3);
  let presence = 0, activity = 0, grasp = 0, letting = 0, music = 1, voice = 0, pitch = 0, tick = 0;
  let psi = new Float32Array(0), flow = new Float32Array(0), crowd = [new Float32Array(0), new Float32Array(0)], scratch = new Float32Array(0);

  // A stable subset of each colour. Changing one slider never rescatters
  // the other grains. The last vertices cover the earlier ones in WebGL.
  // With `fade`, the grains just added or left out are drawn part way for a moment.
  function select(red: number, blue: number, purple: number, fade = false, dt = 0) {
    const same = density[0] === red && density[1] === blue && density[2] === purple;
    if (same && !fade && !fading) return;
    // Start from what is on screen.
    if (fade && !fading) { there.fill(0); for (let k = 0; k < visible; k++) there[order[k]] = 1; }
    fading = fade;
    density[0] = red; density[1] = blue; density[2] = purple;
    visible = 0;
    for (const b of [1, 2, 0]) {
      // Red can go past its share: above 100% it draws on grains beyond the
      // amount, up to every red grain there is.
      let remaining = Math.round(count * (b === 0 ? .4 : .3) * density[b]);
      const soft = fade && b !== 0;
      for (let i = 0, end = b === 0 ? MAX_BEADS : count; i < end && (soft || remaining > 0); i++) {
        if (band[i] !== b) continue;
        let kind = b;
        if (soft) {
          const u = there[i] = remaining > 0 ? Math.min(1, there[i] + dt / FADE) : Math.max(0, there[i] - dt / FADE);
          remaining--;
          if (!u) continue;
          // The fade rides on the band number, which stays the nearest whole one.
          kind = b + .4 * (1 - u * u * (3 - 2 * u));
        } else remaining--;
        const src = i * BEAD_FLOATS, dest = visible * BEAD_FLOATS;
        for (let k = 3; k <= 6; k++) out[dest + k] = appearance[src + k];
        out[dest + 4] = kind;
        order[visible++] = i;
      }
    }
  }

  // Every grain pushes on the grains beside it, like magnets held with the
  // same poles facing. The push climbs steeply as two grains close, so it is
  // set by a grain's nearest neighbours and points wherever they happen to
  // be. A kick has to work against it to gather them, and it is part of what
  // spreads them again after. Red is pushed only by red, so nothing that
  // moves the blue and purple grains reaches it.
  const pushedX = new Float32Array(MAX_BEADS), pushedY = new Float32Array(MAX_BEADS);
  const cellOf = new Int32Array(MAX_BEADS), sorted = new Int32Array(MAX_BEADS);
  const sx = new Float32Array(MAX_BEADS), sy = new Float32Array(MAX_BEADS);
  const fx = new Float32Array(MAX_BEADS), fy = new Float32Array(MAX_BEADS);
  let starts = new Int32Array(1), across = 0, down = 0, near = 0;
  function oppose(energy: number) {
    const strength = OPPOSE * energy;
    if (!(strength > 0)) { pushedX.fill(0, 0, count); pushedY.fill(0, 0, count); return; }
    // Sort the grains by cell so neighbours sit together in memory.
    starts.fill(0);
    for (let k = 0; k < visible; k++) {
      const i = order[k];
      const cx = Math.max(0, Math.min(across - 1, Math.floor((x[i] + MARGIN) / near)));
      const cy = Math.max(0, Math.min(down - 1, Math.floor((y[i] + 1.1) / near)));
      starts[(cellOf[i] = cy * across + cx) + 1]++;
    }
    const cells = across * down;
    for (let c = 0; c < cells; c++) starts[c + 1] += starts[c];
    for (let k = 0; k < visible; k++) {
      const i = order[k], at = starts[cellOf[i]]++;
      sorted[at] = i; sx[at] = x[i]; sy[at] = y[i]; fx[at] = fy[at] = 0;
    }
    for (let c = cells; c > 0; c--) starts[c] = starts[c - 1];
    starts[0] = 0;
    const reach = near * near, soft = .03 * reach;
    for (let cy = 0; cy < down; cy++) for (let cx = 0; cx < across; cx++) {
      const cell = cy * across + cx, from = starts[cell], to = starts[cell + 1];
      if (from === to) continue;
      // This cell, then the four neighbours not yet visited. Each pair once.
      for (let side = 0; side < 5; side++) {
        let a = from, b = to;
        if (side) {
          const nx = cx + (side === 1 || side === 4 ? 1 : side === 3 ? -1 : 0), ny = cy + (side === 1 ? 0 : 1);
          if (nx < 0 || nx >= across || ny >= down) continue;
          a = starts[ny * across + nx]; b = starts[ny * across + nx + 1];
        }
        for (let i = from; i < to; i++) {
          const px = sx[i], py = sy[i], red = band[sorted[i]] === 0;
          for (let j = side ? a : i + 1; j < b; j++) {
            if ((band[sorted[j]] === 0) !== red) continue;
            const u = px - sx[j], v = py - sy[j], d2 = u * u + v * v;
            if (d2 >= reach) continue;
            const f = strength * (reach / (d2 + soft) - 1) / Math.sqrt(d2 + soft);
            fx[i] += u * f; fx[j] -= u * f;
            fy[i] += v * f; fy[j] -= v * f;
          }
        }
      }
    }
    // However tightly a kick packs them, no grain is thrown faster than
    // the eye can follow.
    const limit = 30;
    for (let at = 0; at < visible; at++) {
      const i = sorted[at], size = Math.sqrt(fx[at] * fx[at] + fy[at] * fy[at]), scale = size > limit ? limit / size : 1;
      pushedX[i] = fx[at] * scale; pushedY[i] = fy[at] * scale;
    }
  }

  // The room each grain gets, and the cells that find its neighbours, go by how many there are.
  function measure() {
    near = 1.3 * Math.sqrt(2 * width / Math.max(1, count));
    across = Math.ceil((width + 2 * MARGIN) / near) + 1;
    down = Math.ceil(2.2 / near) + 1;
    starts = new Int32Array(across * down + 1);
  }
  /** Scatter the beads afresh. The same field always starts from the same state. */
  function reset(beads: number, aspect: number, wall: number) {
    rand.rewind(start); redRand.rewind(seed * 4099 + 71);
    life = 40 * rand(); travelled = 90 * rand(); origin = 0;
    base = count = Math.min(BEADS, beads); amount = 1;
    width = 2 * aspect;
    density.fill(-1);
    fresh = true;
    select(1, 1, 1);
    tick = 0;
    measure();
    columns = Math.ceil((width + 2 * MARGIN) / CELL) + 1;
    psi = new Float32Array((columns + 2) * (ROWS + 2));
    flow = new Float32Array(columns * ROWS * NODE);
    crowd = [new Float32Array(columns * ROWS), new Float32Array(columns * ROWS)];
    scratch = new Float32Array(columns * ROWS);
    // Place every grain there could be, so adding some later moves none of the others.
    for (let i = 0; i < MAX_BEADS; i++) {
      x[i] = -MARGIN + rand() * (width + 2 * MARGIN);
      y[i] = (2 * rand() - 1) * wall * border[i] * .94;
      vx[i] = vy[i] = held[i] = grip[i] = 0;
    }
    stir.fill(0); blast.fill(0); alive.fill(0);
    music = 1; pokeX = pokeY = NaN; coast = 0;
    rings.length = 0; ringSpeed = lastClap = 0; sinceRing = 1; middle = width / 2;
    live = 1; shown = 0; paused = false;
    presence = activity = grasp = letting = voice = pitch = 0;
    pack();
  }

  // Each current is the curl of a slowly changing potential, so it neither
  // gathers nor thins the beads. The potential fades to nothing at the soft
  // walls, which turns the flow along them.
  function currents(wall: number) {
    const stride = columns + 2;
    for (let k = 0; k < 3; k++) {
      const f = CURRENT_SIZE[k], z = life * CURRENT_RATE[k] + 37 * k;
      for (let j = 0; j < ROWS + 2; j++) {
        const py = -1 + (j - 1) * CELL;
        const edge = Math.max(0, Math.min(1, (wall * 1.22 + .1 - Math.abs(py)) / .36));
        const ramp = edge * edge * (3 - 2 * edge);
        for (let i = 0; i < stride; i++) {
          const px = -MARGIN + (i - 1) * CELL + travelled;
          psi[j * stride + i] = ramp * (noise(px * f, py * f, z)
            + .42 * noise(px * f * 2.3 + 11, py * f * 2.3, z * 1.7 + 5));
        }
      }
      const scale = CURRENT_NORM[k] / (2 * CELL);
      for (let j = 0; j < ROWS; j++) for (let i = 0; i < columns; i++) {
        const at = (j + 1) * stride + i + 1, o = (j * columns + i) * NODE + k * 2;
        flow[o] = (psi[at + stride] - psi[at - stride]) * scale;
        flow[o + 1] = (psi[at - 1] - psi[at + 1]) * scale;
      }
    }
  }

  // Beads take up room. Count them into the grid, soften the count, and push
  // each bead down the slope toward emptier water. A formation that the kick
  // lets go of spreads back out by itself instead of hanging in place.
  function crowding(wall: number, push: number) {
    const maxColumn = columns - 1.001, maxRow = ROWS - 1.001, room = [0, 0];
    for (const c of crowd) c.fill(0);
    for (let k = 0; k < visible; k++) {
      const i = order[k], group = band[i] ? 1 : 0, c = crowd[group];
      room[group]++;
      const gx = Math.max(0, Math.min(maxColumn, (x[i] + MARGIN) / CELL));
      const gy = Math.max(0, Math.min(maxRow, (y[i] + 1) / CELL));
      const cx = Math.floor(gx), cy = Math.floor(gy), fx = gx - cx, fy = gy - cy;
      const at = cy * columns + cx;
      c[at] += (1 - fx) * (1 - fy); c[at + 1] += fx * (1 - fy);
      c[at + columns] += (1 - fx) * fy; c[at + columns + 1] += fx * fy;
    }
    for (let group = 0; group < 2; group++) {
      const c = crowd[group];
      for (let pass = 0; pass < 2; pass++) {
        for (let j = 0; j < ROWS; j++) for (let i = 0; i < columns; i++) {
          const at = j * columns + i;
          scratch[at] = .25 * c[i ? at - 1 : at] + .5 * c[at] + .25 * c[i < columns - 1 ? at + 1 : at];
        }
        for (let j = 0; j < ROWS; j++) for (let i = 0; i < columns; i++) {
          const at = j * columns + i;
          c[at] = .25 * scratch[j ? at - columns : at] + .5 * scratch[at] + .25 * scratch[j < ROWS - 1 ? at + columns : at];
        }
      }
      // Relative to an even spread of this many beads between the walls.
      const even = Math.max(1, room[group]) * CELL * CELL / ((width + 2 * MARGIN) * 2 * wall);
      const scale = PRESSURE * push / (2 * CELL * even);
      for (let j = 0; j < ROWS; j++) for (let i = 0; i < columns; i++) {
        const at = j * columns + i, o = at * NODE + 6 + 2 * group;
        flow[o] = (c[i ? at - 1 : at] - c[i < columns - 1 ? at + 1 : at]) * scale;
        flow[o + 1] = (c[j ? at - columns : at] - c[j < ROWS - 1 ? at + columns : at]) * scale;
      }
    }
  }

  // Each red grain near the end of a live kick listens a distance of its own past it, where there is no sound.
  const past = (i: number) => {
    const left = ending - x[i];
    return band[i] === 0 && left >= 0 && left < thinning ? astray[i] * thinning : 0;
  };
  const soundAt = (i: number) => band[i] === 2 ? heardAt(Math.hypot(x[i] - middle, y[i])) : (x[i] + drift[i] + past(i)) / width;
  function pack() {
    for (let k = 0; k < visible; k++) {
      const i = order[k], o = k * BEAD_FLOATS;
      out[o] = x[i] / width; out[o + 1] = y[i]; out[o + 2] = held[i];
      out[o + 7] = soundAt(i);
      if (live < 1) {
        out[o + 2] = heldAt[i] + (out[o + 2] - heldAt[i]) * live;
        out[o + 7] = lightAt[i] + (out[o + 7] - lightAt[i]) * live;
      }
    }
  }
  /** Keep the light of what is on screen from the moment of a pause, and give it back over a moment on play. */
  function keepLight(still: boolean, playing: boolean, dt: number) {
    if (still && !playing && shown > 0) {
      if (!paused) for (let i = 0; i < MAX_BEADS; i++) {
        const own = soundAt(i);
        lightAt[i] = live < 1 ? lightAt[i] + (own - lightAt[i]) * live : own;
        heldAt[i] = live < 1 ? heldAt[i] + (held[i] - heldAt[i]) * live : held[i];
      }
      paused = true; live = 0;
    } else { paused = false; if (live < 1) live = still ? Math.min(1, live + dt / .4) : 1; }
  }

  // What the sound asks of each grain this frame, worked out once and then
  // used by every substep.
  const tug = new Float32Array(MAX_BEADS), goalX = new Float32Array(MAX_BEADS), goalY = new Float32Array(MAX_BEADS);
  const carryX = new Float32Array(MAX_BEADS), carryY = new Float32Array(MAX_BEADS);
  const streamX = new Float32Array(MAX_BEADS), streamY = new Float32Array(MAX_BEADS);
  const shoveX = new Float32Array(MAX_BEADS), shoveY = new Float32Array(MAX_BEADS);
  const eddyX = new Float32Array(MAX_BEADS), eddyY = new Float32Array(MAX_BEADS);
  // How high the grain's band reaches here, and how firmly that draws it in.
  const top = new Float32Array(MAX_BEADS), inward = new Float32Array(MAX_BEADS);
  const waveAt = new Float32Array(2048), crest = new Float32Array(2048);
  // How near the start of a kick each column is, when nothing was drawn before it: 1 at the start, 0 further in.
  const opening = new Float32Array(2048);
  // Where a live kick breaks off, and over how much of the lane it thins out before that.
  let ending = 0, thinning = 0;
  let easing = 0;   // how much of its way a drifting grain goes in this step

  // Kicks come in small at the right and are at full height by the middle of
  // the lane. They keep it to the left, where they come apart instead.
  const taper = (at: number) => {
    const u = Math.max(0, Math.min(1, (width - at) / (.36 * width)));
    return .3 + .7 * u * u * (3 - 2 * u);
  };
  const SPOT = 2, WINDOW = .16;
  // Where the mouse is, in lane units, while it can push grains about. NaN when it can't.
  let pokeX = NaN, pokeY = NaN, pokeVX = 0, pokeVY = 0, coast = 0;
  /** The mouse is at (px, py) in lane units, or gone when either is NaN. Only felt while the music is paused. */
  function poke(px: number, py: number, dt = 0) {
    if (px === px && py === py && pokeX === pokeX && dt > 0) {
      pokeVX = pokeVX * .5 + .5 * (px - pokeX) / dt; pokeVY = pokeVY * .5 + .5 * (py - pokeY) / dt;
    } else pokeVX = pokeVY = 0;
    pokeX = px; pokeY = py;
  }
  // The first instant of a kick gathers the sand around the middle of its waves. Then it runs out along them.
  let gather = 0;
  // Where the kicks still hold once the bass has stopped: a front that runs
  // from the playhead to the left edge. Right of it the grains are let go.
  let front = Infinity, standing = 0;
  const SWEEP = 2.6;   // lane widths a second
  /** The point of the kick waveforms in view that is nearest to a grain, from whichever side it lies. */
  function nearest(i: number, at: number, texel: number) {
    at += drift[i] / texel;
    let found = 0;
    const middle = Math.round(at / SPOT) * SPOT, tip = crest[Math.max(0, Math.min(2047, middle))] * depth[i] * (1 - .95 * gather), far = Math.ceil(WINDOW / texel);
    const py = Math.max(-tip, Math.min(tip, y[i]));
    let best = Infinity;
    for (let off = 0; off <= far && off * texel * off * texel < best; off += SPOT) for (let way = off ? -1 : 1; way <= 1; way += 2) {
      const j = middle + way * off;
      if (j < 0 || j + SPOT > 2047) continue;
      const a = waveAt[j], b = waveAt[j + SPOT];
      if (!(a === a) || !(b === b)) continue;
      const on = Math.max(Math.min(a, b), Math.min(Math.max(a, b), py)), part = a === b ? .5 : (on - a) / (b - a);
      const dx = (j + SPOT * part - at) * texel, d = dx * dx + (on - py) * (on - py);
      if (d < best) { best = d; goalX[i] = x[i] + dx; goalY[i] = on; found = j; }
    }
    // A kick that breaks a silence has no straight edge: the grains it gathers there trail off to the left.
    drift[i] += (TRAIL * width * astray[i] * opening[found] - drift[i]) * easing;
    return best < Infinity;
  }

  /**
   * Advance by `dt` seconds. `scroll` is how far the arrangement moved left
   * in that time: zero while paused or after a seek, so the beads stay put
   * and find their way to whatever is under them now.
   */
  function step(dt: number, scroll: number, lane: Lane, feel: Feel, playing = true) {
    const wanted = Math.max(0, Math.min(MOST, feel.amount ?? 1));
    if (wanted !== amount) {
      amount = wanted; count = Math.min(MAX_BEADS, Math.round(base * amount));
      density.fill(-1);
      measure();
    }
    // Grains scattered afresh are simply there.
    select(feel.red, feel.blue, feel.purple, feel.fade, fresh ? Infinity : dt);
    fresh = false;
    keepLight(!!feel.still, playing, dt);
    if (!count || !(dt > 0)) { pack(); return; }
    // The music lets go of the grains, and takes them back, over a moment
    // rather than at once. Paused, they keep their speed and float off on the
    // currents; played again, every pull fades back in where they are.
    music += ((playing ? 1 : 0) - music) * (1 - Math.exp(-dt / (playing ? .45 : .35)));
    const m = music < .002 ? 0 : music;
    // The belt coasts to a stop on a pause and gathers speed again on play,
    // so the whole field never halts or lurches in one frame.
    const moving = scroll / dt;
    coast = playing && m > .99 ? moving : coast + (moving - coast) * (1 - Math.exp(-dt / (playing ? .3 : .5)));
    scroll = coast * dt;
    const { strip, fraction, hit, resonance, formation, voiced } = lane;
    const upright = feel.vertical ?? 1, sideways = feel.horizontal ?? 1, keep = (feel.keep ?? 0) * m;
    // Below 1 the grains themselves slow down, to a stop at 0. Above 1 the
    // currents and bursts carry them harder and the waveforms stand taller.
    const slowY = Math.min(1, upright), slowX = Math.min(1, sideways);
    const boostY = Math.max(1, upright), boostX = Math.max(1, sideways);
    const tall = 1 + .1 * (boostY - 1), height = .78 * tall / 255, calm = 1 - .9 * keep;
    const ease = (from: number, to: number, time: number) => from + (to - from) * (1 - Math.exp(-dt / time));
    activity = ease(activity, playing ? 1 : 0, .115);
    shown = feel.still ? Math.max(shown, activity) : activity;
    const idle = 1 - m;   // how far the music has let go, which is how much the mouse is felt
    // As a kick lets go of the grains it gathered, they push apart a little.
    const slam = lane.slam * m, shape = formation[0] * m;
    if (feel.sweep && m > 0 && lane.now[0] > .12) { front = Infinity; standing = Math.max(shape, standing * Math.exp(-dt / 2)); }
    else if (feel.sweep && front === Infinity && standing > .05) front = width * (lane.playhead ?? .5);
    else if (front !== Infinity) { front -= SWEEP * width * dt; if (front < -MARGIN) { front = Infinity; standing = 0; } }
    gather = slam > gather ? slam : ease(gather, slam, .03);
    letting *= Math.exp(-dt / .12);
    if (paused) letting = grasp = 0;   // a pause isn't a kick letting go
    if (shape > grasp) grasp = shape;
    if (grasp > .1 && shape < .8 * grasp) { letting = Math.max(letting, grasp); grasp = 0; }
    for (let b = 0; b < 3; b++) { const now = lane.now[b] * m; alive[b] = ease(alive[b], now, now > alive[b] ? .05 : .3); }
    // The voice glides between notes instead of stepping.
    voice = ease(voice, voiced[0] * m, .08);
    if (m > 0 && voiced[0] > 0) pitch = ease(pitch, voiced[1], .06);
    presence = ease(presence, lane.presence, .35);
    const wall = wallAt(feel.spread);
    life += dt;
    travelled += scroll;
    for (let b = 0; b < 3; b++) {
      stir[b] = ease(stir[b], resonance[b] * m, .25);
      const level = b === 0 ? 0 : hit[b] * m;   // claps leave the red grains alone
      // A new hit starts from a new place, so no two bursts push alike.
      if (level > blast[b] + .25) origin = .7 * wall * (2 * rand() - 1);
      blast[b] = level > blast[b] ? level : ease(blast[b], level, .05);
    }
    // Ride the belt to where the lane data was measured before anything
    // else. A kick's cycles can be narrower than one frame of scrolling.
    for (let k = 0; k < visible; k++) { const i = order[k]; x[i] -= band[i] === 2 ? scroll * GLIDE : scroll; }
    // The color of purple spreads from the middle of the screen, over the
    // moving grains. Every clap sets off a ring that shoves those it passes outward.
    middle = width / 2; head = lane.playhead ?? .5;
    if (scroll > 0) ringSpeed = RIPPLE * scroll / dt;
    sinceRing += dt;
    const clap = hit[2] * m;
    if (clap > lastClap + .2 && sinceRing > .09) { rings.push({ at: 0, push: Math.min(1.4, clap) }); sinceRing = 0; }
    lastClap = clap > lastClap ? clap : lastClap + (clap - lastClap) * Math.min(1, dt / .05);
    for (const ring of rings) ring.at += ringSpeed * dt;
    while (rings.length && rings[0].at > .75 * width) rings.shift();
    // The currents and the crowd change slowly. Refresh one on each frame
    // and the other on the next.
    const flowing = tick === 0 || (tick & 1) === 1, pushing = (tick & 1) === 0;
    tick++;
    if (flowing) currents(wall);
    if (pushing) { crowding(wall, Math.min(1, feel.energy)); oppose(feel.energy * calm); }
    const gain = [0, 1, 2].map(b => DRIFT * (b === 2 ? Math.max(WIND, feel.flow) : feel.flow) * (.55 + 1.15 * stir[b]) * calm);
    const swell = [0, 1, 2].map(b => SWELL * (b === 2 ? Math.max(WIND, feel.flow) : feel.flow) * calm);
    const burst = feel.burst ?? 1, push = Math.min(2, feel.energy);
    const texels = 2046 / width, maxColumn = columns - 1.001, maxRow = ROWS - 1.001;
    for (let j = 0; j < 2048; j++) {
      const o = STRIP_ROW + j * 4;
      waveAt[j] = m > 0 && strip[o + 2] > 20 ? (strip[o] - strip[o + 1]) * height * taper((j - 1) / texels) : NaN;
    }
    easing = 1 - Math.exp(-dt / .13);
    for (let j = 0, since = 0, start = -1e4; j < 2048; j++) {
      if (waveAt[j] === waveAt[j]) { if (since > GAP * 2046) start = j; since = 0; } else since++;
      opening[j] = Math.max(0, 1 - (j - start) / (TRAIL * 2046));
    }
    // Live, a kick breaks off right of the present, where it hasn't been heard yet.
    if (lane.playhead !== undefined) {
      const present = Math.ceil(2046 * lane.playhead);
      let j = 2047; while (j > present && waveAt[j] !== waveAt[j]) j--;
      const seen = j > present && j < 2045;
      if (seen) ending = (j - 1) / texels;
      thinning = ease(thinning, seen ? Math.min(TRAIL * width, .8 * (j - present) / texels) : 0, .05);
    } else thinning = 0;
    // The height of the waves around each point.
    for (let j = 0; j < 2048; j += 32) {
      let most = 0;
      for (let k = Math.max(0, j - 48); k < Math.min(2048, j + 80); k += 2) if (waveAt[k] === waveAt[k]) most = Math.max(most, Math.abs(waveAt[k]));
      crest.fill(most, j, j + 32);
    }
    // A higher note swings the blue path wider.
    const reach = [0, Math.min(.9, wall) * (.42 + voice * .26 * pitch), .55 * Math.min(1, wall)];
    // This and `move` are functions of their own, not one long loop, for Safari.
    // It drops its fast version of a whole function when a rare branch of it
    // first runs, and in one as long as this it took 11 seconds to recover.
    const attend = (i: number) => {
      const b = band[i], px = x[i], py = y[i];
      const t = Math.max(0, Math.min(2046.999, (b === 2 ? heardAt(Math.abs(px - middle)) * width : px) * texels + 1 + fraction));
      const t0 = Math.floor(t), tf = t - t0, at = t0 * 4, o = STRIP_ROW + at;
      const read = (n: number) => (strip[n] * (1 - tf) + strip[n + 4] * tf) / 255;
      let force = 0, drawn = 0, roof = 0;
      streamX[i] = streamY[i] = 0;
      if (b === 0) {
        // A kick pulls on every red grain around it, toward whichever part
        // of its waveform is nearest. Near the left edge it loses them one by one.
        const kick = Math.max(formation[0] * m, slam);
        if (kick <= .02) drift[i] *= Math.exp(-dt / .27);
        if (kick > .02 && px > DISSOLVE * width * hardy[i] && nearest(i, t, 1 / texels)) force = kick;
        // Once the bass stops, the kicks hold until the front reaches them.
        swept[i] = 0;
        if (front !== Infinity) {
          if (px < front && px > DISSOLVE * width * hardy[i] && nearest(i, t, 1 / texels)) force = Math.max(force, standing * m);
          else if (px >= front) { force = 0; swept[i] = 1; }
        }
        // Bass without a kick draws the red in toward a low, rolling swell.
        if (m > 0) {
          const bass = Math.max(read(o + 3), .9 * read(at));
          drawn = m * formation[3] * Math.min(1, bass * 2.2) * (1 - Math.min(1, 1.3 * force));
          roof = bass * .6 * tall * (1 + .6 * Math.min(1, feel.energy) * noise((px + travelled) * 1.5, 20, life * 1.6));
        }
      } else if (m > 0) {
        // Blue and purple have two winding paths each. A path is a current:
        // what sounds there, voice and tune for blue and highs for purple,
        // carries the grains near it along. It leans them in and no more.
        const level = Math.max(read(at + b), b === 1 ? read(STRIP_ROW * 2 + at) * voice : 0);
        const turn = TWIST[b] * (px - middle) + TURN[b] * life, path = reach[b] * Math.sin(turn);
        const strand = path * py < 0 ? -1 : 1, off = strand * path - py, close = Math.exp(-off * off / (PATH * PATH));
        const slope = strand * reach[b] * TWIST[b] * Math.cos(turn), along = 1 / Math.sqrt(1 + slope * slope);
        // Purple keeps winding at any setting of the sliders.
        const stirred = b === 2 ? Math.max(WIND, push) : push, river = b === 2 ? WIND * GLIDE * scroll / dt * close * calm : 0;
        const power = m * level ** .7 * (.25 + .75 * alive[b]) * stirred * calm, speed = STREAM[b] * power * close;
        streamX[i] = -speed * along * boostX;
        streamY[i] = (-speed * along * slope - river * slope + LEAN * (.15 * Math.min(1, stirred) * calm + power) * off * close * (b === 2 ? .45 : 1)) * boostY;
        held[i] = ease(held[i], Math.min(1, power * close), .08);
        roof = level * (b === 1 ? .69 : .76) * tall;
      }
      // Persistence at its end: the water stills, and every band settles inside its own outline.
      if (keep > drawn) { if (b === 0) roof = read(at) * .62 * tall; drawn = keep; }
      // Each grain goes in to its own depth, so they don't line up along the edge.
      tug[i] = force; inward[i] = drawn; top[i] = roof * (keep > .5 ? 1 : .25 + .95 * depth[i]);

      // The fluid and the crowd, sampled where the grain is.
      if (!flowing && !pushing) return;
      const gx = Math.max(0, Math.min(maxColumn, (px + MARGIN) / CELL));
      const gy = Math.max(0, Math.min(maxRow, (py + 1) / CELL));
      const cx = Math.floor(gx), cy = Math.floor(gy), fx = gx - cx, fy = gy - cy;
      const c00 = (cy * columns + cx) * NODE, c10 = c00 + NODE, c01 = c00 + columns * NODE, c11 = c01 + NODE;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
      if (flowing) {
        let tx = 0, ty = 0;
        for (let n = 0; n < 3; n++) {
          const u = flow[c00 + 2 * n] * w00 + flow[c10 + 2 * n] * w10 + flow[c01 + 2 * n] * w01 + flow[c11 + 2 * n] * w11;
          const v = flow[c00 + 2 * n + 1] * w00 + flow[c10 + 2 * n + 1] * w10 + flow[c01 + 2 * n + 1] * w01 + flow[c11 + 2 * n + 1] * w11;
          const share = ride[i * 3 + n];
          tx += share * u; ty += share * v;
          if (n === (b + 1) % 3) { eddyX[i] = u; eddyY[i] = v; }
        }
        // Under the currents runs a slow swell, like the sea's: water there
        // goes round in wide circles, and each grain follows as far as it can.
        const roll = .9 * (px + travelled) - 1.1 * life, deep = 1.7 * (px + travelled) - 1.6 * life + 2;
        tx = tx * gain[b] + swell[b] * (Math.cos(roll) + .5 * Math.cos(deep));
        ty = ty * gain[b] + swell[b] * (Math.sin(roll) + .5 * Math.sin(deep));
        carryX[i] = tx * pace[i] * boostX; carryY[i] = ty * pace[i] * boostY;
      }
      if (pushing) {
        const g = b ? 8 : 6;
        shoveX[i] = flow[c00 + g] * w00 + flow[c10 + g] * w10 + flow[c01 + g] * w01 + flow[c11 + g] * w11 + pushedX[i];
        shoveY[i] = flow[c00 + g + 1] * w00 + flow[c10 + g + 1] * w10 + flow[c01 + g + 1] * w01 + flow[c11 + g + 1] * w11 + pushedY[i];
      }
    };
    for (let k = 0; k < visible; k++) attend(order[k]);

    const steps = Math.max(1, Math.ceil(dt * SUBSTEPS_HZ));
    const h = dt / steps, belt = scroll / dt;
    const span = width + 2 * MARGIN, centre = width * (lane.playhead ?? .5), crush = 1 + 1.6 * gather, loose = 1 - .8 * keep;
    const move = (i: number) => {
      const b = band[i];
      let px = x[i], py = y[i], ux = vx[i], uy = vy[i], dragX = 0, dragY = 0, hold = 0;
      let ax = 0, ay = 0;
      if (b === 0) {
        // Quick to feel a kick, slow to forget it, and never two grains alike.
        const force = tug[i], decay = swept[i] ? .06 + .1 * attack[i] : m > .5 ? linger[i] * feel.release * .5 : .075 + .4 * attack[i];
        grip[i] += (force - grip[i]) * (force > grip[i] ? h / (attack[i] * .25 + h) : h / (decay + h));
        const dx = goalX[i] + offX[i] * loose - px, dy = goalY[i] + offY[i] * loose - py, d = Math.sqrt(dx * dx + dy * dy) + 1e-4;
        const firm = grip[i] * grip[i];
        if (grip[i] > .01 && d < 3) {
          // The pull speeds a grain up all the way in, harder the closer it
          // is. Only right beside the waveform does the water slow it down.
          const pull = PULL * feel.pull * crush * firm * affinity[i] * Math.sqrt(lightness[i]) / (1 + d * d * (1 - .8 * gather) / (REACH * REACH));
          const close = Math.exp(-d * d / .01);
          ax += pull * dx / d * Math.min(1, d / .03); ay += pull * dy / d * Math.min(1, d / .03);
          hold = .8 * firm * Math.min(1, feel.pull) * affinity[i];
          dragX = dragY = 15 * hold * close;
          held[i] += (grip[i] * (.45 + .55 * close) * Math.min(1, 1.15 * affinity[i]) - held[i]) * h / (.025 + h);
          // Letting go, the grains it gathered push apart, each its own way.
          if (letting > .01) {
            const away = REPEL * burst * letting * lightness[i] * Math.min(1, 3 * grip[i]);
            ax += boostX * away * (wayX[i] - .4 * dx / d); ay += boostY * away * (wayY[i] - .4 * dy / d);
          }
        } else held[i] -= held[i] * h / (.05 + h);
      }
      // The water carries a grain rather than placing it. Heavier ones take
      // longer to pick up a change of direction, and trail the belt a little.
      const slip = (1 - .75 * hold) * (b === 0 ? 1 + 1.2 * letting : 1);
      ax += ((carryX[i] + (b === 2 ? 0 : lag[i] * belt)) * slip + streamX[i] - ux * (1 - .6 * hold)) / settle[i] + shoveX[i] * slip;
      ay += (carryY[i] * slip + streamY[i] - uy * (1 - .6 * hold)) / settle[i] + shoveY[i] * slip;
      // Outside its band's outline a grain is drawn in. Inside it is free.
      const outside = Math.abs(py) - top[i];
      if (inward[i] > 0 && outside > 0) { ay -= Math.sign(py) * 18 * inward[i] * Math.min(.3, outside) * (1 + 10 * keep); dragY += (1 + 6 * keep) * inward[i]; }

      // Claps and snares push outward from the playhead through the eddies.
      const push = blast[b];
      if (b === 2) {
        const dx = px - middle, far = Math.sqrt(dx * dx + py * py) + .02;
        for (const ring of rings) {
          const off = (far - ring.at) / .13;
          if (off > 2.5 || off < -2.5) continue;
          // Out as the front arrives and back behind it, like a wave, so
          // the middle doesn't empty into the edges.
          const a = ring.push * RING * 2.3 * off * Math.exp(-off * off) / (1 + .35 * far) * lightness[i] * calm * feel.energy;
          ax += boostX * a * dx / far; ay += boostY * a * .7 * py / far;
        }
      } else if (push > .01) {
        const dx = px - centre, dy = py - origin;
        const near = 1 / (1 + dx * dx / 1.3);
        const a = push * BLAST * near * near * lightness[i] * calm;
        const inv = .7 / Math.sqrt(dx * dx + dy * dy + .06);
        ax += boostX * a * (dx * inv + .85 * eddyX[i]);
        ay += boostY * a * (.5 * dy * inv + .85 * eddyY[i]);
      }

      // Paused, the mouse parts the grains around it like a hand in water,
      // and drags a little of the water along with it.
      if (idle > 0 && pokeX === pokeX) {
        const dx = px - pokeX, dy = py - pokeY, d2 = dx * dx + dy * dy;
        if (d2 < .5) {
          const d = Math.sqrt(d2) + .02, near = Math.exp(-d2 / (POKE * POKE));
          const a = idle * near * lightness[i] * (SHOVE / d);
          ax += a * dx; ay += a * dy;
          ax += idle * near * 3 * (pokeVX - ux); ay += idle * near * 3 * (pokeVY - uy);
        }
      }
      // The walls are cushions, not surfaces. They start to lean on a bead
      // well inside the lane, where the currents can still carry it off.
      // Long before that the water drifts back to the middle, so the sand thins out toward the edges.
      const out = py / wall; ay -= RETURN * out * out * out * (b ? 1 : .5);
      const over = Math.abs(py) - wall * border[i] + .16;
      if (over > 0) ay -= (py > 0 ? 150 : -150) * over * over + 14 * over * uy;
      if (Math.abs(py) > CEILING) ay -= Math.sign(py) * 900 * (Math.abs(py) - CEILING) + 24 * uy;
      // Apply drag implicitly. It can slow a grain down but never fling it the other way.
      ux = (ux + ax * h) / (1 + dragX * h); uy = (uy + ay * h) / (1 + dragY * h);
      const least = b === 2 ? WIND : 0;
      px += ux * h * Math.max(least, slowX); py += uy * h * Math.max(least, slowY);
      if (Math.abs(py) > 1.12) { py = 1.12 * Math.sign(py); uy *= -.3; }
      if (px < -MARGIN || px > width + MARGIN) {
        px += px < 0 ? span : -span;
        py = (2 * (b ? rand() : redRand()) - 1) * wall * border[i] * .94;
        ux = uy = grip[i] = held[i] = drift[i] = 0;
      }
      x[i] = px; y[i] = py; vx[i] = ux; vy[i] = uy;
    };
    for (let s = 0; s < steps; s++) for (let n = 0; n < visible; n++) move(order[n]);
    if (m < 1) for (let k = 0; k < visible; k++) { const i = order[k]; if (band[i]) held[i] *= Math.exp(-dt * idle / .08); }
    pack();
  }

  return {
    /** Packed in draw order: x, y, grip, size, band, tone, glint, sample x. */
    out, x, y, vx, vy, held, band, affinity,
    get count() { return count; },
    get visible() { return visible; },
    get width() { return width; },
    /** Eased 0..1: whether this track is sounding at the playhead. Unlit beads stay faintly visible while it is. */
    get presence() { return presence; },
    get activity() { return activity; },
    /** The same for drawing: with `still`, a pause doesn't take the light away. */
    get shown() { return shown; },
    reset, step, poke,
  };
}
