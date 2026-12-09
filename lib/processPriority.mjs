/** @format */

/**
 * CPU priority for the child processes the server starts.
 *
 * Everything the server spawns ran at the same priority as the server itself,
 * so a burst of thumbnails or a cache run competed on equal terms with the
 * requests the web UI and SMB browsing were waiting on. A niced process only
 * yields when the CPU is contended; on an idle machine it runs as fast as
 * before.
 *
 * Not lowered: the on-demand HLS ffmpeg (someone is watching it, and on the
 * iGPU it uses little CPU) and the player's probes.
 *
 * Dependency-free so the cache worker can import it.
 */

import { getPriority, setPriority } from 'node:os';

/** Work someone is waiting for: thumbnails, viewer images, their probes. */
export const NICE_INTERACTIVE = 5;
/** Work nobody is waiting for: the cache and index workers (their children inherit it). */
export const NICE_BACKGROUND = 10;

/**
 * Lower `proc`'s priority to `nice`, never raise it. A child of an already
 * niced process (a thumbnail ffmpeg inside the cache worker) keeps the higher
 * value it inherited — the service runs as root, which could raise it again.
 *
 * Best-effort: a process that has already exited, or a platform that refuses,
 * keeps its priority.
 *
 * @param {import('child_process').ChildProcess} proc
 * @param {number} nice
 */
export function lowerPriority(proc, nice) {
  const pid = proc?.pid;
  if (!pid) return;
  try {
    if (getPriority(pid) < nice) setPriority(pid, nice);
  } catch {
    // Exited already, or not permitted
  }
}
