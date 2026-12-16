/** @format */

import { readdir, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { shouldSkipScanEntry } from './cachePaths.mjs';
import { matchesShareType } from './shareTypes.mjs';
import { Semaphore } from './semaphore.mjs';

export const MAX_TYPE_RESULTS = 20000;

const DIR_BATCH = 16;
const STAT_BATCH = 256;

// Share links are public: without a cap, a few visitors (or one script) could
// keep the disk busy walking a large share over and over.
const walkSlots = new Semaphore(2);

/**
 * Every file of one type in a shared folder and all its subfolders.
 *
 * Hidden entries and cache dirs are left out, as in the folder listing.
 * Symlinks are too: one that may be served points inside the share, so its
 * target is already listed at its own path, and following them could loop.
 *
 * @param {string} rootDir - absolute path of the folder to search
 * @param {string} innerPath - the same folder relative to the share root ('' for the root)
 * @param {string} type - one of SHARE_TYPES
 * @param {{ topNames?: Set<string>|null, signal?: AbortSignal, limit?: number }} [options]
 *   topNames: restrict the entries directly under rootDir to these names
 * @returns {Promise<{ files: object[], truncated: boolean }>} Files as in the
 *   folder listing, plus `dir` (their folder relative to the share root); `id`
 *   is the path relative to the share root, since names may repeat.
 * @throws when rootDir itself can't be read, or on abort
 */
export async function listShareFilesByType(rootDir, innerPath, type, { topNames = null, signal, limit = MAX_TYPE_RESULTS } = {}) {
  await walkSlots.acquire(1, signal);
  try {
    const found = [];
    const pending = [{ abs: rootDir, inner: innerPath, isRoot: true }];

    while (pending.length > 0 && found.length <= limit) {
      signal?.throwIfAborted();
      await Promise.all(
        pending.splice(-DIR_BATCH).map(async ({ abs, inner, isRoot }) => {
          let entries;
          try {
            entries = await readdir(abs, { withFileTypes: true });
          } catch (err) {
            if (isRoot) throw err;
            return; // unreadable, or removed since its parent was read
          }
          for (const entry of entries) {
            const { name } = entry;
            if (name.startsWith('.') || entry.isSymbolicLink()) continue;
            if (isRoot && topNames && !topNames.has(name)) continue;
            const entryPath = join(abs, name);
            if (entry.isDirectory()) {
              if (shouldSkipScanEntry(name, entryPath)) continue;
              pending.push({ abs: entryPath, inner: inner ? `${inner}/${name}` : name });
            } else if (matchesShareType(name, type)) {
              found.push({ abs: entryPath, dir: inner, name });
            }
          }
        }),
      );
    }

    const truncated = found.length > limit;
    if (truncated) found.length = limit;

    const files = [];
    for (let i = 0; i < found.length; i += STAT_BATCH) {
      signal?.throwIfAborted();
      const batch = await Promise.all(
        found.slice(i, i + STAT_BATCH).map(async ({ abs, dir, name }) => {
          try {
            const stats = await lstat(abs);
            return {
              id: dir ? `${dir}/${name}` : name,
              name,
              dir,
              size: stats.size,
              isDirectory: false,
              createdAt: stats.birthtime,
              updatedAt: stats.mtime,
            };
          } catch {
            return null;
          }
        }),
      );
      files.push(...batch.filter(Boolean));
    }
    return { files, truncated };
  } finally {
    walkSlots.release();
  }
}
