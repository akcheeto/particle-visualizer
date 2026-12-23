import { DRUM_WAVE_HZ, type SongAudio } from './audio';
import { PARAM_DEFAULT, audioEndBeat, beatSec, evalLane, gridTime, sourceBeat, toSong, type Clip, type ParamId, type Song } from './model';
import { SPECTRUM_HZ, SPECTRUM_STRIDE as STRIDE, traceClaps } from './spectrum';

export const clamp = (v: number) => Math.max(0, Math.min(1, v));
const eq = (v: number) => v < 0.5 ? (2 * v) ** 2 : 2 * v;
const filter = (ratio: number) => 1 / Math.sqrt(1 + ratio ** 8);
export const DEFAULT_HOLD_MS = 160;
export const DEFAULT_KICK_LENGTH = 3;
// A hit is sampled over this much time behind the playhead, so a short clap
// can't fall between two frames.
export const HIT_WINDOW = .024;
// How long the first instant of a kick crushes the grains before letting go.
export const CRUSH = .1;
/** The longest a kick's shape takes to fade once its hold is over. */
export const FADE = .19;

// Music carries far more energy in the bass than in the highs. These weights
// put a balanced mix at about the same level in all three ranges, so a colour
// stands out only when its range does. The fourth is the sub-bass.
export const BALANCE = [1, 2.1, 3.1, 1];
/** A range's weighted loudness against the loud parts of the whole song, as 0..1. Quiet stays clearly quiet. */
export const shownLevel = (x: number) => x > 0 ? 1 - Math.exp(-1.6 * x ** 1.7) : 0;
/** How hard each range is sounding right now: up at once, down over about a tenth of a second. */
export function pulse(now: Float32Array, level: (band: number, framesAgo: number) => number) {
  for (let b = 0; b < 3; b++) {
    now[b] = 0;
    for (let j = 0; j < 40; j += 2) now[b] = Math.max(now[b], level(b, j) * (1 - j / 40));
  }
}

// Index the start of the most recent low drum attack in recording time.
// Stretch only that attack's trace, leaving the ruler and the next hit fixed.
function kickStarts(drums: Uint8Array) {
  const starts = new Int32Array(drums.length / STRIDE);
  let last = -1000;
  for (let j = 0; j < starts.length; j++) {
    const level = drums[j * STRIDE + 3];
    if (j - last > 20 && level >= 48 && level - (drums[(j - 1) * STRIDE + 3] ?? 0) > 22) last = j;
    starts[j] = last;
  }
  return starts;
}

// Ease in and out in arrangement time, including when seeking between frames.
export function smooth(x: number) {
  const u = clamp(x);
  return u * u * (3 - 2 * u);
}
export function release(age: number, hold: number, fade: number) {
  return 1 - smooth((age - hold) / fade);
}

/**
 * How a kick plays out, given the gap in seconds since the one before: a crush,
 * the shape opening and holding, then letting go. On steady, fast kicks it lets
 * go in time for the grains to fly before the next one lands, and in a roll
 * every stage shrinks with the gap so each hit still shows. Turning Persistence
 * well up holds the shape regardless.
 */
export function kickTiming(hold: number, gap: number) {
  const crush = Math.max(.03, Math.min(CRUSH, .35 * gap));
  // In a roll the shape stays up between hits and only bounces.
  if (gap < .22) return { crush, end: Math.max(1.3 * gap, Math.min(hold, .3)), fade: .06, rise: .04 * crush / CRUSH };
  const room = Math.max(.02, .55 * gap - crush);
  return {
    crush, end: crush + (hold <= room ? hold : room + (hold - room) * smooth((hold - .18) / .25)),
    fade: Math.max(.02, Math.min(FADE, .25 * gap)), rise: .04 * crush / CRUSH,
  };
}
/** How hard a kick `age` seconds old is crushing. */
export const crushing = (age: number, crush: number) => release(age, .14 * crush, .64 * crush);

const LOUD_STEP = 25;   // frames between readings of the local loudness
/** The 95th percentile of `level` within `reach` frames either side, as a smooth function of the frame. */
function loudness(frames: number, reach: number, level: (frame: number) => number) {
  const n = Math.ceil(frames / LOUD_STEP) + 1, per = 5, parts = LOUD_STEP / per;
  const bins = new Uint16Array(n * parts), counts = new Uint32Array(512), side = Math.ceil(reach / LOUD_STEP);
  for (let k = 0; k < bins.length; k++) bins[k] = k * per < frames ? Math.min(511, Math.round(level(k * per))) : 0;
  const percentile = (total: number) => {
    let left = total * .05;
    for (let v = 511; v > 0; v--) if ((left -= counts[v]) < 0) return v;
    return 0;
  };
  for (const v of bins) counts[v]++;
  // Never read near-silence as if it were the loudest thing in the song.
  const least = Math.max(8, .2 * percentile(bins.length)), out = new Float32Array(n);
  counts.fill(0);
  let from = 0, to = 0;
  for (let k = 0; k < n; k++) {
    for (const end = Math.min(n, k + side + 1) * parts; to < end; to++) counts[bins[to]]++;
    for (const start = Math.max(0, k - side) * parts; from < start; from++) counts[bins[from]]--;
    out[k] = Math.max(least, percentile(to - from));
  }
  return (frame: number) => {
    const x = Math.max(0, Math.min(n - 1.001, frame / LOUD_STEP)), k = Math.floor(x);
    return out[k] + (out[k + 1] - out[k]) * (x - k);
  };
}

/** A kick's cycles are drawn this much wider than Kick length alone makes them, so they read as a wave. */
const WIDEN = 3;
/** How far a kick is stretched along the lane. In a roll it is drawn tighter, so each hit still shows a few cycles. */
export const stretchOf = (length: number, gap: number) => Math.max(Math.min(1, length), Math.min(length * WIDEN, gap / .045));

/** Where the `other` levels hold how strongly clear notes sound, whatever plays them. */
export const NOTE = 5;
/**
 * Blue shows notes at least this strongly, however quiet they are beside the rest.
 * No more than what `fuller` takes for a held melody, or notes would count there twice.
 */
export const NOTE_LIGHT = .7;

/** What a lane needs from a recording. `claps` is traced from the drums when left out. */
export type Heard = Pick<SongAudio, 'spectrum' | 'drumWave'> & { claps?: Float32Array };

// A scrolling strip of spectral peaks. Anchor buckets to the arrangement,
// not the screen, so a transient doesn't change shape as it crosses a pixel.
export function laneData(c: Clip, song: Song, audio: Heard) {
  const end = audioEndBeat(c, song);
  const { drums, bass, vocals, other } = audio.spectrum;
  const frames = Math.max(drums.length, bass.length, vocals.length, other.length) / STRIDE;
  // How loud the music is around a moment: the loud parts of the four bars
  // before it and the four after, all ranges together. Every level is read
  // against this one number, so a quiet passage still fills the lane while the
  // ranges keep their real proportions to each other.
  const around = loudness(frames, Math.round(16 * 60 / c.bpm * SPECTRUM_HZ), j => {
    let sum = 0;
    for (let b = 0; b < 3; b++) for (const stem of [drums, bass, vocals, other]) {
      if (b !== 1 || stem !== drums) sum += ((stem[j * STRIDE + b] ?? 0) * BALANCE[b]) ** 2;
    }
    return Math.sqrt(sum / 3);
  });
  const now = new Float32Array(3);
  const claps = audio.claps ?? traceClaps(drums);
  const starts = kickStarts(drums);
  // Where the kick after each one starts.
  const nexts = new Int32Array(starts.length).fill(1e9);
  for (let j = starts.length - 2; j >= 0; j--) nexts[j] = starts[j + 1] !== starts[j] ? starts[j + 1] : nexts[j + 1];
  // Kick, clap body and clap air at the playhead. These are raw levels. The
  // beads have mass, so the easing in and out happens in their motion.
  const hit = new Float32Array(3);
  let presence = 0;
  const resonance = new Float32Array(3);
  // A lane-wide drive for each guide, independent of its shape at each x.
  const formation = new Float32Array(4); // kick, mid, high, sub
  // The voice at the playhead: how strongly it is sounding, and where its
  // pitch sits between the bottom and top of this singer's range (-1..1).
  const voiced = new Float32Array(2);
  // The first instant of a kick, before the hold: 1 as it lands, gone
  // within about 160 ms.
  let slam = 0;
  // Row one holds the band envelopes and drum onset. Row two holds signed
  // kick excursions in RG, trace intensity in B and sub-bass in A. Row three
  // holds the vocal level in R. Only the first two rows are drawn from.
  const row = 2048 * 4;
  const strip = new Uint8Array(row * 3);
  // Place each pitch by how it ranks among all the notes in this vocal: the
  // lowest it reaches is -1, its middle note 0 and its highest 1. A voice
  // that sits on one note and dips now and then still moves the whole way.
  const range = (() => {
    const seen = new Uint32Array(256);
    let total = 0;
    for (let j = 5; j < vocals.length; j += STRIDE) if (vocals[j]) { seen[vocals[j]]++; total++; }
    if (total < 25) return null;
    const rank = new Float32Array(256);
    for (let p = 1, below = 0; p < 256; below += seen[p++]) rank[p] = 2 * (below + .5 * seen[p]) / total - 1;
    // Neighbouring pitches share their rank, so vibrato doesn't flutter.
    const smoothed = new Float32Array(256);
    for (let p = 1; p < 256; p++) {
      let sum = 0, n = 0;
      for (let k = Math.max(1, p - 4); k <= Math.min(255, p + 4); k++) { sum += rank[k]; n++; }
      smoothed[p] = sum / n;
    }
    return smoothed;
  })();
  let pitchAge = Infinity;
  // Null when the notes weren't measured.
  let measured = false;
  for (let j = NOTE; j < other.length && !measured; j += STRIDE) measured = other[j] > 0;
  let note: number | null = null;
  const get = (id: ParamId, b: number) => evalLane(c.lanes[id], b, PARAM_DEFAULT[id]);
  // Mid, high and sub levels on a coarse grid behind the playhead, newest
  // first. A band is a trigger when it rises above what it has just been
  // doing, so a steady wash of hats or a held note is not one long trigger.
  const TRIGGER_STEP = 3 / SPECTRUM_HZ, BED_FROM = 3, BED_SPAN = 13;
  let history = new Float32Array(0), slot = -1;
  // Set while only the four levels at one moment are wanted.
  let probe: Float32Array | null = null;
  const moment = new Float32Array(4), recentLevels = new Float32Array(20 * 4);
  // How hard a kick lands in the low range, from its first 50 ms.
  function punch(start: number) {
    let peak = 0;
    for (let j = start; j < start + 12; j++) peak = Math.max(peak, drums[j * STRIDE] ?? 0);
    return peak;
  }
  function measure(t: number, offset: number, samples: number, length: number, elapsed = 0, hold = 0, clapGain = 1) {
    const b = toSong(c, t);
    if (c.muted || b < c.inBeat || b >= end) return;
    const seconds = gridTime(c, song, sourceBeat(c, b));
    const at = Math.floor(seconds * SPECTRUM_HZ);
    if (at < 0 || at >= frames) return;
    const loud = around(at);
    const vol = get('vol', b) ** 2;
    const drum = get('drums', b) ** 2;
    const voice = get('vocals', b) ** 2;
    const inst = get('other', b) ** 2;
    const sweep = get('filter', b) - 0.5;
    const cutoff = sweep < 0 ? 20000 * (70 / 20000) ** (-2 * sweep) : 20 * 450 ** (2 * sweep);
    const pass = (hz: number) => sweep === 0 ? 1 : filter(sweep < 0 ? hz / cutoff : cutoff / hz);
    const low = eq(get('low', b)) * pass(85);
    const onset = (drums[at * STRIDE + 3] ?? 0) / 255 * drum * vol * low;
    // The vocal stem alone, as loud as it is in the mix.
    const sung = 1 - Math.exp(-(vocals[at * STRIDE + 1] ?? 0) / 255 * voice * vol * eq(get('mid', b)) * pass(900) * 9);
    if (offset < 0) {
      // A single attack excites every visible kick in this track together.
      // Only the initial rise drives the hold, never the long drum tail.
      if (starts[at] >= 0 && at - starts[at] < 7) {
        // The hold is counted from the end of the crush, so the waveform
        // has its full time on show after it opens.
        const weight = .25 + .75 * shownLevel(1.3 * punch(starts[at]) * drum * vol * low / loud);
        const gap = (starts[at] - (starts[starts[at] - 1] ?? -1000)) / SPECTRUM_HZ, timing = kickTiming(hold, gap);
        const force = weight * clamp(onset * 2.2) * smooth(elapsed / timing.rise) * release(elapsed, timing.end, timing.fade);
        formation[0] = Math.max(formation[0], force);
        slam = Math.max(slam, weight * clamp(onset * 2.2) * crushing(elapsed, timing.crush));
      }
      if (range) {
        voiced[0] = Math.max(voiced[0], smooth((sung - .12) / .3) * release(elapsed, hold, .11));
        // The most recent pitch stands in through consonants and breaths.
        // Faint bleed left in the stem by the separation doesn't count.
        const pitch = vocals[at * STRIDE + 5] ?? 0;
        if (pitch && sung > .15 && elapsed < pitchAge) {
          pitchAge = elapsed;
          voiced[1] = range[pitch];
        }
      }
      if (elapsed <= HIT_WINDOW) {
        presence = Math.max(presence, clamp(vol * 5));
        const clap = clapGain * (claps[at] ?? 0) * drum * vol * 1.24;
        hit[0] = Math.max(hit[0], clamp(onset * 1.22));
        hit[1] = Math.max(hit[1], clamp(.97 * clap * eq(get('mid', b)) * pass(900)));
        hit[2] = Math.max(hit[2], clamp(.90 * clap * eq(get('high', b)) * pass(6200)));
      }
    } else {
      strip[offset + 3] = Math.round(255 * clamp(onset));
      if (range) strip[row * 2 + offset] = Math.round(255 * sung);
    }
    const start = starts[at] / SPECTRUM_HZ;
    const age = seconds - start;
    // Stretching a kick widens the stretch of lane it is drawn over by the
    // same amount, so it still shows the whole kick down to its tail and
    // not only the first few cycles. The next kick always cuts it short.
    const shown = .42 * Math.max(1, length / 1.6);
    if (offset >= 0 && age < shown && start >= 0 && drum * vol * low > 0) {
      const traceTime = start + age / stretchOf(length, (nexts[at] - starts[at]) / SPECTRUM_HZ);
      const pos = Math.max(0, traceTime * DRUM_WAVE_HZ - .5);
      const i = Math.floor(pos);
      const left = audio.drumWave[i] ?? 0, right = audio.drumWave[i + 1] ?? 0;
      const sample = (left + (right - left) * (pos - i)) / 32768;
      const gain = drum * vol * low * release(age, shown - .12, .12);
      const trace = Math.round(234 * Math.tanh(sample * 3.1 * gain) * (.5 + .5 * shownLevel(1.3 * punch(starts[at]) * gain / loud)));
      strip[row + offset] = Math.max(0, trace);
      strip[row + offset + 1] = Math.max(0, -trace);
      const source = Math.floor(traceTime * SPECTRUM_HZ);
      let peak = 0;
      for (let j = Math.max(0, source - 4); j <= source + 1; j++) peak = Math.max(peak, drums[j * STRIDE] ?? 0);
      strip[row + offset + 2] = Math.round(255 * clamp(peak * gain / 55) * Math.sqrt(shownLevel(1.3 * punch(starts[at]) * gain / loud)));
    }
    if (offset < 0 && slot < 0 && !probe) return;
    for (let band = offset < 0 && !probe ? 1 : 0; band < 4; band++) {
      let peak = 0;
      // Short trailing window keeps the carrier's zero crossings out of the contour.
      const start = Math.max(0, at - Math.max(band === 3 ? 8 : band === 0 ? 4 : 2, samples));
      const channel = band === 3 ? 4 : band;
      // Let sung phrases lead the blue contour without losing other mids.
      const vocalGain = voice * (band === 1 ? 1.4 : 1);
      // Blue is the tune: voice, melody and bass notes, without the drums.
      const drumGain = band === 1 ? 0 : drum;
      for (let j = start * STRIDE + channel; j <= at * STRIDE + channel; j += STRIDE) {
        const d = (drums[j] ?? 0) * drumGain, s = bass[j] ?? 0;
        const v = (vocals[j] ?? 0) * vocalGain, o = (other[j] ?? 0) * inst;
        peak = Math.max(peak, d*d + s*s + v*v + o*o);
      }
      const gain = band === 0 ? low : band === 1 ? eq(get('mid', b)) * pass(900)
        : band === 2 ? eq(get('high', b)) * pass(6200) : eq(get('low', b)) * pass(45);
      const level = shownLevel(Math.sqrt(peak) * vol * gain * BALANCE[band] / loud);
      const played = band === 1 && measured ? (other[at * STRIDE + NOTE] ?? 0) / 255 * clamp(inst * vol * gain) : 0;
      if (probe) { probe[band] = level; if (band === 1 && measured) note = Math.max(note ?? 0, played); }
      else if (offset < 0) {
        // Read trigger history in seconds, even when the trigger is already
        // off-screen at high zoom. A paused preview ignores these drives.
        history[slot * 3 + band - 1] = level;
      } else {
        strip[offset + band + (band === 3 ? row : 0)] = Math.round(255 * Math.max(level, NOTE_LIGHT * played));
      }
    }
  }

  return (time: number, bars: number, clap = 1, holdMs = DEFAULT_HOLD_MS, length = DEFAULT_KICK_LENGTH) => {
    const span = bars * 4 * beatSec(c);
    const step = span / 2046;
    const center = Math.floor(time / step);
    strip.fill(0);
    hit.fill(0);
    formation.fill(0);
    voiced.fill(0);
    presence = slam = 0;
    note = measured ? 0 : null;
    pitchAge = Infinity;
    const samples = Math.ceil(step * SPECTRUM_HZ * c.bpm / song.bpm);
    for (let j = 0; j < 2048; j++) measure((center + j - 1024) * step, j * 4, samples, length);
    const hold = holdMs / 1000;
    slot = -1;
    for (let j = 0; j / SPECTRUM_HZ <= hold + CRUSH + FADE; j++) {
      const elapsed = j / SPECTRUM_HZ;
      measure(time - elapsed, -1, 0, length, elapsed, hold, clap);
    }
    const recent = Math.ceil((hold + .11) / TRIGGER_STEP) + 1, slots = recent + BED_FROM + BED_SPAN;
    if (history.length !== slots * 3) history = new Float32Array(slots * 3);
    history.fill(0);
    for (slot = 0; slot < slots; slot++) measure(time - slot * TRIGGER_STEP, -1, 0, length, Infinity, hold, clap);
    for (let band = 1; band < 4; band++) {
      let bed = 0;
      for (let k = BED_FROM; k < BED_FROM + BED_SPAN; k++) bed += history[k * 3 + band - 1];
      for (let k = 0; k < recent; k++) {
        const level = history[k * 3 + band - 1];
        const rise = level - 1.1 * bed / BED_SPAN - .03;
        const drive = smooth(rise / .16) * release(k * TRIGGER_STEP, hold, .11);
        if (drive > formation[band]) formation[band] = drive;
        bed += history[(k + BED_FROM + BED_SPAN) * 3 + band - 1] - history[(k + BED_FROM) * 3 + band - 1];
      }
    }
    // The tune keeps its shape for as long as it sounds, not only as it starts.
    slot = -1;
    for (let j = 0; j < 20; j++) {
      probe = moment; probe.fill(0);
      measure(time - j * 2 / SPECTRUM_HZ, -1, 0, length, Infinity, hold, clap);
      recentLevels.set(moment, j * 4);
    }
    probe = null;
    pulse(now, (b, j) => recentLevels[j / 2 * 4 + b]);
    // It sets how large and bright the blue grains are, so quiet notes count here too.
    now[1] = Math.max(now[1], NOTE_LIGHT * (note ?? 0));
    formation[1] = Math.max(formation[1], .8 * smooth(now[1] / .4));
    // So does a bass line.
    formation[3] = Math.max(formation[3], .95 * smooth(now[0] / .3));
    const fraction = time / step - center;
    // A tapered window behind the playhead follows the sound while smoothing
    // out the fluctuations of individual cycles. It sets how hard each
    // band's current is stirred.
    resonance.fill(0);
    const window = Math.min(1024, .32 / step);
    let total = 0;
    for (let i = 0; i + fraction < window; i++) {
      const x = (i + fraction) / window;
      const weight = x * (1 - x);
      total += weight;
      for (let b = 0; b < 3; b++) resonance[b] += weight * strip[(1024 - i) * 4 + b];
    }
    if (total) for (let b = 0; b < 3; b++) resonance[b] /= 255 * total;
    // `origin` numbers the first texel on the arrangement, so a place in
    // the strip can be found again on a later frame after it has scrolled.
    return { strip, span, fraction, hit, resonance, presence, formation, voiced, note, slam, now, origin: center - 1024 };
  };
}
