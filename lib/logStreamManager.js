/**
 * Log Stream Manager
 *
 * Streams real-time log file appends to WebSocket subscribers.
 *
 * Subscription-based: the 1s polling loop only runs while at least one
 * client is subscribed to the `logs` channel. server.js calls
 * startLogStream / stopLogStream as subscribers come and go.
 *
 * No history is stored or replayed. When polling starts, the offset is
 * pinned to the current end of the active log file so subscribers only
 * see lines written from that moment forward — they build their own
 * scrollback from the delta stream.
 *
 * Each tick emits one or more messages:
 *   { type: 'logs', payload: { newLines, offset, logPath } }
 * Bursts larger than MAX_BROADCAST_BYTES are split across multiple
 * messages so no single WS frame balloons.
 */

const { open, stat } = require('fs/promises');
const { resolve } = require('path');

const LOG_PATHS = [
  '/var/log/truecloud/output.log',
  resolve(process.cwd(), '.next/logs/server.log'),
  resolve(process.cwd(), 'logs/app.log'),
  resolve(process.cwd(), 'app.log'),
];

// Cap WS payload size for log broadcasts. A single frame carrying hundreds
// of KB of log text stalls the socket and inflates client memory.
const MAX_BROADCAST_BYTES = 64 * 1024;

// Most new bytes read per tick. The tick used to read the WHOLE log file every
// second (output.log is append-only and only grows), so an open logs panel
// cost more CPU and memory the older the log got. Now only what was appended
// since the last tick is read, and a burst bigger than this (a crash loop, a
// debug flood) is cut to its last MAX_READ_BYTES: the panel is a live tail,
// not an archive.
const MAX_READ_BYTES = 1024 * 1024;

let logStreamInterval = null;
// Byte offset in lastPath up to which lines have been sent
let lastOffset = 0;
let lastPath = null;
// A slow read must not overlap the next tick and send its lines twice
let ticking = false;

async function findActiveLogPath() {
  for (const path of LOG_PATHS) {
    try {
      await stat(path);
      return path;
    } catch {
      continue;
    }
  }
  return null;
}

function chunkLinesByBytes(lines, maxBytes = MAX_BROADCAST_BYTES) {
  const chunks = [];
  let current = [];
  let currentBytes = 0;
  for (const line of lines) {
    const lineBytes = Buffer.byteLength(String(line), 'utf-8') + 6; // JSON overhead per element
    if (current.length > 0 && currentBytes + lineBytes > maxBytes) {
      chunks.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(line);
    currentBytes += lineBytes;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

async function checkAndBroadcastNewLogs() {
  if (ticking) return;
  ticking = true;
  try {
    const logPath = await findActiveLogPath();
    if (!logPath) return;

    const { size } = await stat(logPath);

    // First read after (re)start, or a different file became active: pin to
    // the end and emit nothing.
    if (lastPath !== logPath) {
      lastPath = logPath;
      lastOffset = size;
      return;
    }

    // Truncated in place (logrotate copytruncate, `> output.log`): what is
    // there now was written after the truncation, so read it from the start.
    if (size < lastOffset) lastOffset = 0;
    if (size === lastOffset) return;

    let start = lastOffset;
    let skippedBytes = 0;
    if (size - start > MAX_READ_BYTES) {
      skippedBytes = size - MAX_READ_BYTES - start;
      start = size - MAX_READ_BYTES;
    }

    const buffer = Buffer.alloc(size - start);
    const handle = await open(logPath, 'r');
    let bytesRead;
    try {
      ({ bytesRead } = await handle.read(buffer, 0, buffer.length, start));
    } finally {
      await handle.close();
    }
    const data = buffer.subarray(0, bytesRead);

    // Work in bytes and cut only at '\n', so a multi-byte character is never
    // split between two reads.
    let from = 0;
    if (skippedBytes > 0) {
      // Jumped into the middle of a line: drop up to its end.
      const firstNewline = data.indexOf(0x0a);
      if (firstNewline === -1) {
        lastOffset = start + data.length;
        return;
      }
      from = firstNewline + 1;
    }
    // Only whole lines. An unfinished last line stays for the next tick.
    const lastNewline = data.lastIndexOf(0x0a);
    if (lastNewline < from) {
      if (skippedBytes > 0) lastOffset = start + from;
      return;
    }
    lastOffset = start + lastNewline + 1;

    const newLines = data
      .subarray(from, lastNewline + 1)
      .toString('utf8')
      .split('\n')
      .filter((line) => line.length > 0);
    if (skippedBytes > 0) {
      newLines.unshift(`[log viewer] ${Math.round((skippedBytes + from) / 1024)} KB of log output skipped (too much at once)`);
    }
    if (newLines.length === 0) return;

    if (typeof global.broadcastLogs !== 'function') return;

    for (const chunk of chunkLinesByBytes(newLines)) {
      global.broadcastLogs({
        newLines: chunk,
        offset: lastOffset,
        logPath,
      });
    }
  } catch (error) {
    console.error('[LOGS] Error checking logs:', error);
  } finally {
    ticking = false;
  }
}

/**
 * Start the poller. Called by server.js when the first WS client subscribes
 * to the `logs` channel. No-op if already running.
 */
async function startLogStream() {
  if (logStreamInterval) return;
  console.log('[LOGS] Starting log stream manager');

  // Pin the offset to end-of-file so we don't replay anything that was
  // written before the first subscriber attached.
  const logPath = await findActiveLogPath();
  if (logPath) {
    try {
      const { size } = await stat(logPath);
      lastPath = logPath;
      lastOffset = size;
    } catch {
      lastPath = null;
      lastOffset = 0;
    }
  }

  logStreamInterval = setInterval(checkAndBroadcastNewLogs, 1000);
}

function stopLogStream() {
  if (logStreamInterval) {
    console.log('[LOGS] Stopping log stream manager');
    clearInterval(logStreamInterval);
    logStreamInterval = null;
  }
}

module.exports = { startLogStream, stopLogStream, chunkLinesByBytes, MAX_BROADCAST_BYTES };
