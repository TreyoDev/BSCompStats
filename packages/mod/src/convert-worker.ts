import { readFileSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { convertReplay, type ReplayOf } from './convert.js';

/** One file, read and converted beside the games' own thread. Says the body, or null. */
const { path, of } = workerData as { path: string; of: ReplayOf };
const body = convertReplay(readFileSync(path), of);
parentPort!.postMessage(body, body ? [body.buffer as ArrayBuffer] : []);
