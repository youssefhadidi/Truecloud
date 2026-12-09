/** @format */

import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { lowerPriority, NICE_INTERACTIVE } from './processPriority.mjs';

// Per-user scan state. One scan runs per admin userId; additional sockets
// for the same user share that scan and receive identical snapshots.
//
// The walk and its serialization run in lib/workers/storageScanWorker.mjs.
// This side only forwards the frames it prints, as they are: it used to
// JSON.stringify the whole folder map and duplicate list on the server's event
// loop every 400 ms, once per subscriber.
//
// Shape: Map<userId, {
//   child: ChildProcess,
//   subscribers: Set<WebSocket>,
//   behind: Set<WebSocket>,      // skipped the latest progress frame
//   startFrame: string | null,
//   progressFrame: string | null,
//   endFrame: string | null,     // 'done' or 'error'
//   stopped: boolean,            // killed because nobody is watching
// }>
const scans = new Map();

// A socket with this much still unsent skips progress frames until it catches
// up. Each frame is the full state, so a skipped one is superseded by the
// next; without this a slow connection queued every multi-MB snapshot in the
// server's memory.
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;

const WORKER_PATH = join(process.cwd(), 'lib', 'workers', 'storageScanWorker.mjs');

function sendFrame(ws, frame) {
  if (ws.readyState === 1) ws.send(frame);
}

function frameFor(payload) {
  return JSON.stringify({ type: 'storage-scan', payload });
}

function handleLine(state, line) {
  const tab = line.indexOf('\t');
  if (tab === -1) return;
  const event = line.slice(0, tab);
  const frame = line.slice(tab + 1);

  if (event === 'start') {
    state.startFrame = frame;
    state.subscribers.forEach((ws) => sendFrame(ws, frame));
  } else if (event === 'progress') {
    state.progressFrame = frame;
    state.subscribers.forEach((ws) => {
      if (ws.bufferedAmount > MAX_BUFFERED_BYTES) {
        state.behind.add(ws);
      } else {
        state.behind.delete(ws);
        sendFrame(ws, frame);
      }
    });
  } else if (event === 'done' || event === 'error') {
    end(state, frame);
  }
}

// Final frame. A socket that skipped the last progress frame gets it first,
// whatever its backlog: it carries the totals the final view shows.
function end(state, frame) {
  if (state.endFrame) return;
  state.endFrame = frame;
  state.subscribers.forEach((ws) => {
    if (state.behind.has(ws) && state.progressFrame) sendFrame(ws, state.progressFrame);
    sendFrame(ws, frame);
  });
  state.behind.clear();
}

function startScan() {
  const child = spawn(process.execPath, [WORKER_PATH], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env,
  });
  // Someone is watching the progress, but it must not slow the requests the
  // server is serving meanwhile.
  lowerPriority(child, NICE_INTERACTIVE);

  const state = {
    child,
    subscribers: new Set(),
    behind: new Set(),
    startFrame: null,
    progressFrame: null,
    endFrame: null,
    stopped: false,
  };

  // Frames are newline-delimited and can be megabytes long, so they arrive
  // split across chunks. Buffers are joined before decoding, so a multi-byte
  // character split between two chunks stays intact.
  let pending = [];
  child.stdout.on('data', (chunk) => {
    let start = 0;
    let newline;
    while ((newline = chunk.indexOf(0x0a, start)) !== -1) {
      pending.push(chunk.subarray(start, newline));
      handleLine(state, Buffer.concat(pending).toString('utf8'));
      pending = [];
      start = newline + 1;
    }
    if (start < chunk.length) pending.push(chunk.subarray(start));
  });
  child.stderr.on('data', (data) => {
    console.error('[storage-scan worker]', data.toString().trim());
  });

  const fail = (message) => {
    if (!state.stopped) end(state, frameFor({ event: 'error', message }));
  };
  child.on('error', (err) => fail(`Could not start the scan: ${err.message}`));
  // 'close', not 'exit': 'exit' can come before the last stdout data has been
  // read, which would report a finished scan as a crash.
  child.on('close', (code, signal) => {
    if (!state.endFrame) fail(`The scan stopped unexpectedly (${signal || `exit code ${code}`})`);
  });

  return state;
}

export function addSubscriber(ws) {
  const userId = ws.userId;
  if (!userId) {
    sendFrame(ws, frameFor({ event: 'denied', reason: 'no-user' }));
    return;
  }

  let state = scans.get(userId);
  if (!state) {
    state = startScan();
    scans.set(userId, state);
  }

  state.subscribers.add(ws);

  // Replay current state to this socket so a second tab / reconnect
  // catches up immediately without restarting the walker.
  if (state.startFrame) sendFrame(ws, state.startFrame);
  if (state.progressFrame) sendFrame(ws, state.progressFrame);
  if (state.endFrame) sendFrame(ws, state.endFrame);
}

export function removeSubscriber(ws) {
  const userId = ws.userId;
  if (!userId) return;
  const state = scans.get(userId);
  if (!state) return;
  state.subscribers.delete(ws);
  state.behind.delete(ws);
  if (state.subscribers.size === 0) {
    state.stopped = true;
    if (!state.endFrame) state.child.kill();
    scans.delete(userId);
  }
}
