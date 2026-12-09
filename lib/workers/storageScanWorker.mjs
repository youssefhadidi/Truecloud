/** @format */

/**
 * Storage scan worker: walks UPLOAD_DIR (lib/storageScanner.js) and writes the
 * WebSocket frames for it to stdout, one per line, as `<event>\t<frame JSON>`.
 *
 * WHY A PROCESS:
 * The scan used to run inside the server, and every 400 ms it serialized the
 * entire folder map and duplicate list — once per subscriber — on the event
 * loop every other request was waiting on. Here the walk and the
 * serialization run beside the server; the server only forwards finished
 * strings (lib/storageScanManager.js).
 *
 * stdout lines rather than IPC: IPC with a Bun parent is unreliable (see the
 * index rebuild route), and JSON never contains a raw newline.
 */

import { createScanner } from '../storageScanner.js';

const UPLOAD_DIR = process.env.UPLOAD_DIR || './uploads';

// Snapshot pace: every 400 ms while snapshots are small, slower as they grow
// (about 1 s per MB, at most 3 s). Each one is re-parsed and re-rendered in
// full by the browser, so a large tree at 400 ms kept its tab busy too.
const MIN_INTERVAL_MS = 400;
const MAX_INTERVAL_MS = 3000;

let lastSentAt = 0;
let intervalMs = MIN_INTERVAL_MS;

function emit(event, payload) {
  const frame = JSON.stringify({ type: 'storage-scan', payload });
  process.stdout.write(`${event}\t${frame}\n`);
  return frame.length;
}

function sendProgress(snapshot) {
  const length = emit('progress', snapshot);
  lastSentAt = Date.now();
  intervalMs = Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, Math.round(length / 1000)));
}

const scanner = createScanner(UPLOAD_DIR);

scanner.on('start', (msg) => emit('start', msg));
scanner.on('progress', (snapshot) => {
  if (Date.now() - lastSentAt >= intervalMs) sendProgress(snapshot);
});
scanner.on('done', (msg) => {
  // The last progress before 'done' may have been held back by the pace
  // above; the final totals must reach the client either way.
  sendProgress(scanner.snapshot());
  emit('done', msg);
  // No explicit exit: with the walk over nothing is pending, so the process
  // ends once stdout has drained, and the last frame is never cut off.
});
scanner.on('error', (msg) => {
  emit('error', msg);
  process.exitCode = 1;
});
