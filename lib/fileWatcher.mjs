/** @format */

import chokidar from 'chokidar';
import { PrismaClient } from '@prisma/client';
import { extname, dirname, basename } from 'path';
import { IGNORED_DIR_NAMES, isCachePath } from './cachePaths.mjs';
import { isUploadTempName } from './uploadTemp.js';

const prisma = global.prisma || new PrismaClient();
if (process.env.NODE_ENV !== 'production') global.prisma = prisma;

// One debug line per indexed file went to output.log for every upload, torrent
// file and SMB copy — most of what made the log grow. Opt-in now.
const DEBUG = process.env.FILE_WATCHER_DEBUG === '1';

const logger = {
  debug: (msg, data) => DEBUG && console.log(`[DEBUG] ${msg}`, data || ''),
  info: (msg, data) => console.log(`[INFO] ${msg}`, data || ''),
  warn: (msg, data) => console.warn(`[WARN] ${msg}`, data || ''),
  error: (msg, data) => console.error(`[ERROR] ${msg}`, data || ''),
};

const UPLOAD_DIR = process.env.UPLOAD_DIR || './uploads';
// Matched with String.includes, so the undotted 'stream-cache' also covers a
// '.stream-cache' directory — the two spellings both exist in the wild because
// the default used to differ between modules.
const IGNORED_PATTERNS = IGNORED_DIR_NAMES;

let watcher = null;
let isWatching = false;
let limitWarned = false;

/**
 * Extract owner ID from path (e.g., "user_abc123/file.txt" -> "abc123")
 */
function extractOwnerId(relativePath) {
  const firstSegment = relativePath.split(/[\\/]/)[0];
  if (firstSegment?.startsWith('user_')) {
    return firstSegment.replace('user_', '');
  }
  return null; // shared folder
}

/**
 * Extract file extension (lowercase, without dot)
 */
function getExtension(fileName) {
  const ext = extname(fileName).toLowerCase();
  return ext ? ext.substring(1) : '';
}

/**
 * Get parent directory path relative to UPLOAD_DIR
 */
function getParentPath(relativePath) {
  const parentDir = dirname(relativePath);
  return parentDir === '.' ? '' : parentDir;
}

/**
 * Upsert file index entry
 */
async function upsertFileIndex(relativePath, isDirectory, size = 0) {
  try {
    const name = relativePath.split(/[\\/]/).pop();
    const ownerId = extractOwnerId(relativePath);
    const extension = getExtension(name);
    const parentPath = getParentPath(relativePath);

    await prisma.fileIndex.upsert({
      where: { path: relativePath },
      update: {
        name,
        parentPath,
        extension,
        size: BigInt(size),
        isDirectory,
        lastModified: new Date(),
        indexedAt: new Date(),
      },
      create: {
        path: relativePath,
        name,
        parentPath,
        extension,
        size: BigInt(size),
        isDirectory,
        ownerId,
        lastModified: new Date(),
        indexedAt: new Date(),
      },
    });

    logger.debug('FileIndex upserted', { path: relativePath, isDirectory });
  } catch (error) {
    logger.error('Error upserting FileIndex', { path: relativePath, error: error.message });
  }
}

/**
 * Delete file index entry
 */
async function deleteFileIndex(relativePath) {
  try {
    await prisma.fileIndex.delete({
      where: { path: relativePath },
    });
    logger.debug('FileIndex deleted', { path: relativePath });
  } catch (error) {
    if (error.code !== 'P2025') {
      logger.error('Error deleting FileIndex', { path: relativePath, error: error.message });
    }
  }
}

/**
 * Start file watcher
 */
export function startFileWatcher() {
  if (watcher) {
    logger.warn('FileWatcher already running');
    return;
  }

  logger.info('Starting FileWatcher', { uploadDir: UPLOAD_DIR });

  const startedAt = Date.now();
  watcher = chokidar.watch(UPLOAD_DIR, {
    // Cache dirs configured inside UPLOAD_DIR are matched by resolved path, not
    // by name — a folder literally called 'cache' is not otherwise ignored.
    // In-flight uploads (.upload-tmp-*) are renamed to their final name when
    // done; that rename is the 'add' worth indexing, not the temp file.
    ignored: (path) =>
      IGNORED_PATTERNS.some((pattern) => path.includes(pattern)) ||
      isCachePath(path) ||
      isUploadTempName(basename(path)),
    persistent: true,
    // Polls only files still being written (uploads over SMB, torrents), until
    // their size holds still for stabilityThreshold. 500 ms rather than 100 ms:
    // a torrent writing a thousand files at once is otherwise 10k stats/s.
    awaitWriteFinish: {
      stabilityThreshold: 2000,
      pollInterval: 500,
    },
    ignoreInitial: true,
    depth: 10,
    // Native inotify events, not polling. Polling stat()ed every file in the
    // tree every 2-5 s, forever, whether or not anything changed. It was turned
    // on when the tree held thousands of leftover TrueNAS files; native mode
    // takes one inotify watch per file AND per directory (chokidar watches
    // both), and that tree went past the kernel's limit. If it happens again,
    // the 'error' handler below says so once — raise
    // fs.inotify.max_user_watches rather than going back to polling.
    usePolling: false,
    alwaysStat: false,
    ignorePermissionErrors: true,
  });

  watcher
    .on('add', async (filePath) => {
      const relativePath = filePath.replace(UPLOAD_DIR, '').replace(/^[\\/]/, '').replace(/\\/g, '/');
      try {
        const { size } = await import('fs/promises').then((fs) => fs.stat(filePath));
        await upsertFileIndex(relativePath, false, size);
      } catch (error) {
        logger.error('FileWatcher: error on add', { filePath, error: error.message });
      }
    })
    .on('addDir', async (dirPath) => {
      const relativePath = dirPath.replace(UPLOAD_DIR, '').replace(/^[\\/]/, '').replace(/\\/g, '/');
      await upsertFileIndex(relativePath, true);
    })
    .on('change', async (filePath) => {
      const relativePath = filePath.replace(UPLOAD_DIR, '').replace(/^[\\/]/, '').replace(/\\/g, '/');
      try {
        const { size } = await import('fs/promises').then((fs) => fs.stat(filePath));
        await prisma.fileIndex.update({
          where: { path: relativePath },
          data: {
            size: BigInt(size),
            lastModified: new Date(),
            indexedAt: new Date(),
          },
        });
        logger.debug('FileIndex updated (change)', { path: relativePath });
      } catch (error) {
        logger.error('FileWatcher: error on change', { filePath, error: error.message });
      }
    })
    .on('unlink', async (filePath) => {
      const relativePath = filePath.replace(UPLOAD_DIR, '').replace(/^[\\/]/, '').replace(/\\/g, '/');
      await deleteFileIndex(relativePath);
    })
    .on('unlinkDir', async (dirPath) => {
      const relativePath = dirPath.replace(UPLOAD_DIR, '').replace(/^[\\/]/, '').replace(/\\/g, '/');
      await deleteFileIndex(relativePath);
    })
    .on('error', (error) => {
      if (error?.code === 'ENOSPC' || error?.code === 'EMFILE') {
        // Out of inotify watches (or descriptors): everything past this point
        // goes unwatched. Fires once per path that failed, so say it once.
        if (!limitWarned) {
          limitWarned = true;
          logger.error(
            `FileWatcher: inotify limit reached (${error.code}) — files from here on are not watched and will be missing from search until an index rebuild. ` +
              'Raise it: echo fs.inotify.max_user_watches=524288 > /etc/sysctl.d/90-inotify.conf && sysctl --system',
            { path: error.path },
          );
        }
        return;
      }
      if (error?.code === 'EINVAL' || error?.code === 'EACCES' || error?.code === 'EPERM') {
        logger.warn('FileWatcher: ignored fs error', { code: error.code, path: error.path });
        return;
      }
      logger.error('FileWatcher error', { error: error.message });
    })
    .on('ready', () => {
      isWatching = true;
      // One inotify watch per entry: compare this with
      // /proc/sys/fs/inotify/max_user_watches.
      const watched = Object.values(watcher.getWatched()).reduce((n, names) => n + names.length, 0);
      logger.info('FileWatcher ready and monitoring', {
        mode: 'native',
        watchedEntries: watched,
        startupMs: Date.now() - startedAt,
      });
    });
}

/**
 * Stop file watcher
 */
export async function stopFileWatcher() {
  if (!watcher) {
    logger.warn('FileWatcher not running');
    return;
  }

  logger.info('Stopping FileWatcher');
  await watcher.close();
  watcher = null;
  isWatching = false;
}

/**
 * Get watcher status
 */
export function getWatcherStatus() {
  return {
    watching: isWatching,
  };
}
