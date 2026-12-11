/**
 * Runs `extractText` for one file in a worker thread (see isolated.ts), so a
 * slow or hostile file can't hold up the server, and can be stopped.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { extractText } from './extract';

const { data, name, mime } = workerData as { data: Uint8Array; name: string; mime: string };
void extractText(Buffer.from(data.buffer, data.byteOffset, data.byteLength), name, mime).then(
  (out) => parentPort!.postMessage(out),
);
