/** @format */

import { spawn } from 'child_process';
import fsPromises from 'fs/promises';
import { randomBytes } from 'crypto';
import { resolve, join, extname } from 'node:path';
import { readThumbnailConfig } from '@/lib/thumbnailConfig';
import { IMAGE_EXTENSIONS, VIDEO_EXTENSIONS, PDF_EXTENSIONS } from '@/lib/extensions';
import { thumbnailKey } from '@/lib/thumbnailKey.mjs';
import { Semaphore } from '@/lib/semaphore.mjs';
import { isHeif, resizeHeifWithVips } from '@/lib/heifVips.mjs';

// Shared across the pages-router upload handlers and the app-router thumbnail
// routes, which Next bundles separately — hence globalThis rather than module
// scope, or each bundle would get its own limiter and in-flight map.
//
// Every job is single-threaded (sharp pinned to one libvips thread, ffmpeg
// -threads 1), so the cap is roughly "cores a thumbnail burst may take". It
// used to be 20: a folder of videos started 20 ffmpeg + 20 ffprobe processes on
// a 6-core host, and each running job holds a decoded frame or full-size image
// in RAM. Past the core count, more slots add memory, not throughput. 4 leaves
// room for the web server, SMB and an on-demand transcode.
const THUMBNAIL_CONCURRENCY = Math.max(1, parseInt(process.env.THUMBNAIL_CONCURRENCY, 10) || 4);

const jobs = (globalThis.__thumbnailJobs ??= {
  // Overall cap on concurrent thumbnail generations (sharp / ffmpeg / gs / vips)
  semaphore: new Semaphore(THUMBNAIL_CONCURRENCY),
  // Upload-triggered jobs may hold at most this many of the slots above, so a
  // bulk upload's backlog never queues ahead of thumbnails a user is viewing.
  backgroundSemaphore: new Semaphore(Math.min(2, THUMBNAIL_CONCURRENCY)),
  // thumbnailPath -> Promise, so concurrent requests for one thumbnail share a
  // single generation instead of racing to write the same file.
  inFlight: new Map(),
});

/**
 * Run `generate` to produce `thumbnailPath`, deduplicated against any job
 * already producing the same file and bounded by the shared concurrency limit.
 * @param {string} thumbnailPath
 * @param {() => Promise<void>} generate
 * @param {{ background?: boolean }} [options] - background jobs yield to
 *   on-demand ones by holding at most a couple of slots.
 */
export function runThumbnailJob(thumbnailPath, generate, { background = false } = {}) {
  const existing = jobs.inFlight.get(thumbnailPath);
  // Join the existing job, unless it's a background job still queued behind an
  // upload backlog — then an on-demand request takes over and the queued one
  // is skipped when its turn comes.
  if (existing) {
    if (background || existing.started || !existing.background) return existing.promise;
    existing.superseded = true;
  }

  const entry = { background, started: false, superseded: false, promise: null };
  entry.promise = (async () => {
    if (background) await jobs.backgroundSemaphore.acquire();
    try {
      if (entry.superseded) return;
      await jobs.semaphore.acquire();
      try {
        if (entry.superseded) return;
        entry.started = true;
        await generate();
      } finally {
        jobs.semaphore.release();
      }
    } finally {
      if (background) jobs.backgroundSemaphore.release();
    }
  })().finally(() => {
    if (jobs.inFlight.get(thumbnailPath) === entry) jobs.inFlight.delete(thumbnailPath);
  });
  jobs.inFlight.set(thumbnailPath, entry);
  return entry.promise;
}

// Cache sharp import so it's resolved once, and pin libvips to a single
// internal thread. Under Bun + libheif, default thread counts (= CPU count)
// multiplied by concurrent calls produce native segfaults; keeping libvips
// single-threaded mirrors what the cache worker does (generateCacheWorker.mjs).
let _sharp;
async function getSharp() {
  if (!_sharp) {
    _sharp = (await import('sharp')).default;
    _sharp.concurrency(1);
  }
  return _sharp;
}

/**
 * Run `produce(tmpPath)`, then move the result to `finalPath` in one rename.
 *
 * Every reader treats "the thumbnail file exists" as "the thumbnail is done".
 * Writing in place let a request that arrived mid-generation (from the cache
 * worker, which the in-flight map can't see) or after a crash mid-write serve a
 * truncated image — and then keep it in the memory cache and the browser's.
 * The temp name keeps the .webp extension because ffmpeg picks its output
 * format from it.
 */
async function writeAtomically(finalPath, produce) {
  const tmpPath = finalPath.replace(/\.webp$/, `.${process.pid}-${randomBytes(4).toString('hex')}.tmp.webp`);
  try {
    await produce(tmpPath);
    await fsPromises.rename(tmpPath, finalPath);
  } catch (err) {
    await fsPromises.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

/**
 * Generate an image thumbnail using Sharp.
 * HEIC/HEIF go through the vips CLI out of process (lib/heifVips.mjs) when
 * it's installed.
 * Auto-applies EXIF orientation via .rotate().
 * @param {string|Buffer} filePathOrBuffer - File path or buffer to process
 * @param {string} thumbnailPath - Output path for the thumbnail
 */
export async function generateImageThumbnail(filePathOrBuffer, thumbnailPath) {
  const { size, quality } = await readThumbnailConfig();
  await writeAtomically(thumbnailPath, async (tmpPath) => {
    // HEIC/HEIF: out-of-process vips, which also uses the embedded preview
    if (
      typeof filePathOrBuffer === 'string' &&
      isHeif(filePathOrBuffer) &&
      (await resizeHeifWithVips(filePathOrBuffer, tmpPath, { width: size, height: size, quality }))
    ) {
      return;
    }
    const sharp = await getSharp();
    await sharp(filePathOrBuffer, { failOn: 'none', failOnError: false, limitInputPixels: false })
      .rotate()
      .resize(size, size, { fit: 'inside' })
      .webp({ quality })
      .toFile(tmpPath);
  });
}

/**
 * Get video duration: from the player's probe registry when it already knows
 * the file (no process spawned), otherwise with ffprobe.
 * @param {string} filePath - Path to the video file
 * @returns {Promise<number>} Duration in seconds
 */
async function getVideoDuration(filePath) {
  try {
    // Cache-only lookup — never probes. Loaded lazily so the upload handlers
    // don't pull the registry in until a video thumbnail is actually needed.
    const { peekProbeInfo } = await import('@/lib/probeCache');
    const cached = await peekProbeInfo(filePath);
    if (cached?.durationSecs > 0) return cached.durationSecs;
  } catch {
    // Registry unavailable — fall through to ffprobe.
  }

  return new Promise((resolve, reject) => {
    const ffprobe = spawn('ffprobe', [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1:noprint_wrappers=1',
      filePath,
    ]);

    let output = '';
    ffprobe.stdout.on('data', (data) => {
      output += data.toString();
    });

    ffprobe.on('close', (code) => {
      if (code === 0) {
        const duration = parseFloat(output.trim());
        resolve(isNaN(duration) ? 1 : duration);
      } else {
        // Default to 1 second if ffprobe fails
        resolve(1);
      }
    });

    ffprobe.on('error', () => {
      // Default to 1 second if ffprobe not available
      resolve(1);
    });
  });
}

/**
 * Generate a video thumbnail using FFmpeg.
 * Captures the middle frame of the video for better representation.
 * @param {string} filePath - Path to the video file
 * @param {string} thumbnailPath - Output path for the thumbnail
 * @param {number} [timeoutMs=20000] - Timeout in milliseconds
 */
export async function generateVideoThumbnail(filePath, thumbnailPath, timeoutMs = 20000) {
  return writeAtomically(thumbnailPath, (tmpPath) => extractVideoFrame(filePath, tmpPath, timeoutMs));
}

async function extractVideoFrame(filePath, thumbnailPath, timeoutMs) {
  const { size, quality } = await readThumbnailConfig();

  // Get video duration to extract middle frame
  const duration = await getVideoDuration(filePath);
  const middleTime = Math.floor(duration / 2);

  // Convert seconds to HH:MM:SS.000 format
  const hours = Math.floor(middleTime / 3600);
  const minutes = Math.floor((middleTime % 3600) / 60);
  const seconds = middleTime % 60;
  const timeStr = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.000`;

  const deadline = Date.now() + timeoutMs;
  const args = (keyframesOnly) => videoFrameArgs(filePath, thumbnailPath, timeStr, size, quality, keyframesOnly);

  // Fast path: decode keyframes only (see videoFrameArgs). It can come back
  // empty when no keyframe follows the seek point (a long-GOP screen
  // recording, a clip shorter than one GOP); then decode every frame as before.
  try {
    await runFrameGrab(args(true), timeoutMs);
    if ((await fsPromises.stat(thumbnailPath)).size > 0) return;
  } catch {
    // Fall through to the full decode.
  }
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error(`FFmpeg timeout after ${timeoutMs / 1000} seconds`);
  await runFrameGrab(args(false), remaining);
}

/**
 * ffmpeg argv that writes one frame at `seek` to `outPath`, scaled to fit
 * size x size.
 *
 * keyframesOnly adds -skip_frame nokey, so the decoder skips every frame that
 * is not a keyframe. Without it, an accurate seek decodes every frame from the
 * keyframe before `seek` up to `seek` — up to a full GOP (several seconds of
 * 4K HEVC on one thread) for one thumbnail. With it, the output is the first
 * keyframe at or after `seek`, and ffmpeg only demuxes, not decodes, the frames
 * in between. A keyframe is also a clean picture, never a half-decoded one.
 */
function videoFrameArgs(filePath, outPath, seek, size, quality, keyframesOnly) {
  return [
    '-y',
    '-threads',
    '1',
    ...(keyframesOnly ? ['-skip_frame', 'nokey'] : []),
    '-ss',
    seek,
    '-i',
    filePath,
    '-frames:v',
    '1',
    '-an',
    '-vf',
    `scale=${size}:${size}:force_original_aspect_ratio=decrease:flags=fast_bilinear`,
    '-q:v',
    String(quality),
    outPath,
  ];
}

function runFrameGrab(ffmpegArgs, timeoutMs) {
  return new Promise((resolve, reject) => {
    const ffmpeg = spawn('ffmpeg', ffmpegArgs);
    let errorOutput = '';
    let timedOut = false;

    const timeout = setTimeout(() => {
      timedOut = true;
      ffmpeg.kill();
      reject(new Error(`FFmpeg timeout after ${timeoutMs / 1000} seconds`));
    }, timeoutMs);

    ffmpeg.stderr.on('data', (data) => {
      errorOutput += data.toString();
    });

    ffmpeg.on('close', (code) => {
      clearTimeout(timeout);
      if (timedOut) return;
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg exited with code ${code}: ${errorOutput}`));
    });

    ffmpeg.on('error', (err) => {
      clearTimeout(timeout);
      if (timedOut) return;
      reject(new Error(`FFmpeg spawn error: ${err.message}`));
    });
  });
}

/**
 * Generate a PDF thumbnail using Ghostscript + Sharp.
 * @param {string} filePath - Path to the PDF file
 * @param {string} thumbnailPath - Output path for the thumbnail (.webp)
 * @param {number} [timeoutMs=60000] - Timeout in milliseconds
 */
export async function generatePdfThumbnail(filePath, thumbnailPath, timeoutMs = 60000) {
  return writeAtomically(thumbnailPath, async (tmpPath) => {
    const jpgPath = tmpPath.replace(/\.webp$/, '.jpg');
    try {
      await renderPdfThumbnail(filePath, jpgPath, tmpPath, timeoutMs);
    } finally {
      // Ghostscript leaves a partial page behind on failure or timeout.
      await fsPromises.unlink(jpgPath).catch(() => {});
    }
  });
}

async function renderPdfThumbnail(filePath, jpgPath, thumbnailPath, timeoutMs) {
  const { size, quality } = await readThumbnailConfig();

  // Render at ~2x the thumbnail's long edge for a typical page (A4 / Letter
  // are ~11-11.7in tall) instead of a fixed 150 DPI: that was ~2 MP per page
  // just to be shrunk to `size`, and made scanned / large-format PDFs slow
  // enough to hold connections the viewer itself needed. Anti-aliasing keeps
  // text legible at the low resolution.
  const dpi = Math.max(36, Math.ceil((size * 2) / 11));
  const gsArgs = [
    '-q', '-dNOPAUSE', '-dBATCH', '-dSAFER', '-sDEVICE=jpeg', '-dJPEGQ=90',
    '-dFirstPage=1', '-dLastPage=1', '-dUseCropBox', `-r${dpi}`,
    '-dTextAlphaBits=4', '-dGraphicsAlphaBits=4',
    `-sOutputFile=${jpgPath}`, filePath,
  ];

  return new Promise((resolve, reject) => {
    const gs = spawn('gs', gsArgs);
    let errorOutput = '';
    let timedOut = false;

    const timeout = setTimeout(() => {
      timedOut = true;
      gs.kill();
      reject(new Error(`Ghostscript timeout after ${timeoutMs / 1000} seconds`));
    }, timeoutMs);

    gs.stderr.on('data', (data) => {
      errorOutput += data.toString();
    });

    gs.on('close', async (code) => {
      clearTimeout(timeout);
      if (timedOut) return;

      if (code !== 0) {
        reject(new Error(`Ghostscript exited with code ${code}: ${errorOutput}`));
        return;
      }

      try {
        const sharp = await getSharp();
        await sharp(jpgPath).resize(size, size, { fit: 'inside' }).webp({ quality }).toFile(thumbnailPath);
        resolve();
      } catch (error) {
        reject(new Error(`Sharp conversion failed: ${error.message}`));
      }
    });

    gs.on('error', (err) => {
      clearTimeout(timeout);
      if (timedOut) return;
      reject(new Error('Ghostscript is not installed or not in PATH. Install it with: sudo apt-get install ghostscript'));
    });
  });
}

const THUMBNAIL_DIR = process.env.THUMBNAIL_DIR || './.thumbnails';

/**
 * Fire-and-forget thumbnail generation triggered right after an upload finishes
 * (plus, for images, the viewer-size variant).
 * Mirrors the filename scheme used by the on-demand thumbnail route so a later
 * GET /api/files/thumbnail/[id] finds the cached file instead of regenerating.
 * Errors are swallowed (only logged) — failing to build a thumbnail must not
 * surface as an upload failure.
 */
export function generateThumbnailForUpload(filePath, relativePath, fileName) {
  const ext = extname(fileName).toLowerCase();
  const isImage = IMAGE_EXTENSIONS.includes(ext);
  const isVideo = VIDEO_EXTENSIONS.includes(ext);
  const isPdf = PDF_EXTENSIONS.includes(ext);

  if (!isImage && !isVideo && !isPdf) return;

  const thumbnailsDir = resolve(process.cwd(), THUMBNAIL_DIR);

  (async () => {
    try {
      // Key on name+size (path-independent) so the on-demand thumbnail route
      // finds this pre-generated file even after the folder is renamed/moved.
      const { size } = await fsPromises.stat(filePath);
      const thumbnailFileName = `${thumbnailKey(fileName, size)}.webp`;
      const thumbnailPath = join(thumbnailsDir, thumbnailFileName);

      await fsPromises.mkdir(thumbnailsDir, { recursive: true });

      let thumbnailExists = false;
      try {
        await fsPromises.stat(thumbnailPath);
        thumbnailExists = true;
      } catch {}

      if (!thumbnailExists) {
        await runThumbnailJob(
          thumbnailPath,
          () => {
            if (isImage) return generateImageThumbnail(filePath, thumbnailPath);
            if (isVideo) return generateVideoThumbnail(filePath, thumbnailPath);
            return generatePdfThumbnail(filePath, thumbnailPath);
          },
          { background: true },
        );
      }

      // Then the viewer-size image, so the first open of a new photo is a
      // cache hit instead of a full decode. Background priority; a viewer
      // request for it takes the job over.
      if (isImage) {
        const { pregenerateViewerImage } = await import('@/lib/optimizeImage');
        await pregenerateViewerImage(filePath);
      }
    } catch (error) {
      try {
        const { logger } = await import('@/lib/logger');
        logger.warn('generateThumbnailForUpload - failed', {
          filePath,
          relativePath,
          fileName,
          error: error?.message,
        });
      } catch {
        console.warn('generateThumbnailForUpload - failed', filePath, error?.message);
      }
    }
  })();
}
