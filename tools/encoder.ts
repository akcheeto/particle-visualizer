// What encode.mjs takes from the visualizer: the worker that measures songs,
// which answers through self.onmessage, and the versions of what it saves.
import '../app/song.worker';
export { outdated, VERSIONS } from '../app/saved';
