import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { Extracted } from './extract';

export interface IsolatedOptions {
  /** Give up on a file after this long. Default 30 seconds. */
  timeoutMs?: number;
  /** Heap limit for the worker, in MB. Default 512. */
  maxMemoryMb?: number;
}

/** Files read at the same time. More wait their turn, which caps CPU and memory. */
const MAX_RUNNING = 2;
let running = 0;
const waiting: (() => void)[] = [];

async function takeSlot(): Promise<void> {
  if (running < MAX_RUNNING) {
    running++;
    return;
  }
  // The slot is handed over directly by giveSlot, so `running` stays the same.
  await new Promise<void>((resolve) => waiting.push(resolve));
}

function giveSlot(): void {
  const next = waiting.shift();
  if (next) next();
  else running--;
}

/**
 * `extractText` in a worker thread with a time and memory limit. The server's
 * main thread stays free for other people while a file is read; a file that
 * takes too long or uses too much memory is stopped and counts as unreadable.
 */
export async function extractTextIsolated(
  data: Buffer,
  name: string,
  mime: string,
  opts: IsolatedOptions = {},
): Promise<Extracted> {
  await takeSlot();
  try {
    return await new Promise<Extracted>((resolve) => {
      const worker = new Worker(join(__dirname, 'extract-worker.js'), {
        workerData: { data, name, mime },
        resourceLimits: { maxOldGenerationSizeMb: opts.maxMemoryMb ?? 512 },
      });
      let done = false;
      const finish = (out: Extracted) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        void worker.terminate();
        resolve(out);
      };
      const unreadable: Extracted = { text: null, reason: 'unreadable' };
      const timer = setTimeout(() => finish(unreadable), opts.timeoutMs ?? 30_000);
      worker.once('message', (out: Extracted) => finish(out));
      worker.once('error', () => finish(unreadable));
      worker.once('exit', () => finish(unreadable));
    });
  } finally {
    giveSlot();
  }
}
