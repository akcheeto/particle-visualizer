// What the particle lanes get from a decoded song: its stems' spectra, drum wave and level bands.
import type { GridAnchor, StemId } from './model';

export const PEAK_BUCKET = 24; // 0.5 ms at 48 kHz
export interface WaveBand { levels: Uint8Array[]; detail: Uint8Array[]; attacks: Uint8Array[] }
export interface SongAudio {
  frames: number;
  spectrum: Record<StemId, Uint8Array>;
  /** Signed, low-passed drum samples at one per PEAK_BUCKET frames. */
  drumWave: Int16Array;
  bands: Record<StemId | 'drumMid' | 'drumHigh', WaveBand>;
  grid: GridAnchor[];
}

const RATE = 48000;
export const DRUM_WAVE_HZ = RATE / PEAK_BUCKET;
