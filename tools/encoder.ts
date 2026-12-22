// What encode.mjs takes from the visualizer: the worker that measures songs,
// which answers through self.onmessage, and what reads the files it saves.
import '../app/song.worker';
export { kicksIn, outdated, VERSIONS } from '../app/saved';
