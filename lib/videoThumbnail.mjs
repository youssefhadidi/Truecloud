/** @format */

/**
 * Video thumbnail frame extraction, shared by the on-demand path
 * (lib/thumbnailUtils.js) and the cache worker (lib/workers/generateCacheWorker.mjs).
 * Dependency-free (relative imports only) so the worker can load it.
 *
 * Three things decide how a frame is pulled out:
 *
 * - Decode on the iGPU (VAAPI) when the codec allows it. A 4K 10-bit HEVC
 *   frame — every iPhone video — takes ~0.5-1 s on one CPU core and tens of
 *   milliseconds on the UHD 630's decoder. Frames are copied back to system
 *   memory (no -hwaccel_output_format), so the filter chain below is the same
 *   for both decoders, and ffmpeg itself drops to software decode for a stream
 *   the hardware turns down.
 *
 * - Decode keyframes only (-skip_frame nokey). An accurate seek otherwise
 *   decodes every frame from the previous keyframe to the target: up to a full
 *   GOP for one picture. This comes back empty when no keyframe follows the
 *   seek point (open-GOP HEVC, single-keyframe clips); then every frame is
 *   decoded, as before.
 *
 * - Tone-map HDR (HDR10 / PQ and HLG) to SDR BT.709. Left as is, an iPhone
 *   video's BT.2020 HLG frame is shown as if it were BT.709: grey and washed
 *   out. Mapping after the downscale costs ~30-40 ms at thumbnail size.
 */

import { spawn } from 'node:child_process';
import { access, stat, unlink } from 'node:fs/promises';
import { VAAPI_DEVICE, defaultHwaccel, hasFfmpegFilter, summarizeProbe, SW_TONEMAP } from './hlsEncode.mjs';
import { lowerPriority, NICE_INTERACTIVE } from './processPriority.mjs';

// Highest bit depth the UHD 630 (iHD driver) decodes, per codec. H.264 is
// 8-bit only: Hi10P has no hardware decoder.
const HW_DECODE_MAX_DEPTH = { h264: 8, hevc: 10, vp9: 10, vp8: 8, mpeg2video: 8 };
const PIX_FMT_DEPTH = { yuv420p: 8, yuvj420p: 8, nv12: 8, yuv420p10le: 10, p010le: 10 };

const HDR_TRANSFERS = new Set(['smpte2084', 'arib-std-b67']);

/** HDR10 (PQ) or HLG: shown grey and washed out unless tone-mapped. */
export function isHdr(probe) {
  return HDR_TRANSFERS.has(probe?.colorTransfer);
}

function canHwDecode(probe) {
  const maxDepth = HW_DECODE_MAX_DEPTH[probe?.videoCodec];
  const depth = PIX_FMT_DEPTH[probe?.pixFmt];
  return !!maxDepth && !!depth && depth <= maxDepth;
}

// Per process. A missing render node (iGPU disabled, container without
// /dev/dri) is checked once rather than costing a failed ffmpeg per thumbnail.
let vaapiDevice = null;
function hasVaapiDevice() {
  return (vaapiDevice ??= access(VAAPI_DEVICE).then(
    () => true,
    () => false,
  ));
}

// A device node that exists but cannot decode (driver missing, permissions)
// fails every hardware attempt. After this many failures in a row, stop
// trying for the life of the process; one success resets the count.
const HW_FAILURE_LIMIT = 5;
let hwFailures = 0;

/**
 * The seek for a video's thumbnail frame: the middle, in whole seconds, as an
 * ffmpeg time. 0 when the duration is unknown. Shared so the cache worker and
 * the on-demand route pick the same frame for the same file.
 * @param {number|null} durationSecs
 */
export function middleFrameSeek(durationSecs) {
  const t = Math.floor((durationSecs > 0 ? durationSecs : 1) / 2);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(Math.floor(t / 3600))}:${pad(Math.floor((t % 3600) / 60))}:${pad(t % 60)}.000`;
}

/**
 * ffmpeg argv that writes one frame at `seek` to `output`, scaled to fit
 * size x size.
 */
export function videoThumbnailArgs(input, output, { seek, size, quality, hw, keyframesOnly, toneMap }) {
  // zscale cannot take 4:2:0 at odd dimensions, so the tone-mapped path keeps
  // them even.
  const scale = `scale=${size}:${size}:force_original_aspect_ratio=decrease${toneMap ? ':force_divisible_by=2' : ''}:flags=fast_bilinear`;
  return [
    '-y',
    '-threads',
    '1',
    ...(hw ? ['-hwaccel', 'vaapi', '-hwaccel_device', VAAPI_DEVICE] : []),
    ...(keyframesOnly ? ['-skip_frame', 'nokey'] : []),
    '-ss',
    seek,
    '-i',
    input,
    '-frames:v',
    '1',
    '-an',
    '-vf',
    toneMap ? `${scale},${SW_TONEMAP},format=yuv420p` : scale,
    '-q:v',
    String(quality),
    output,
  ];
}

/**
 * Probe what a thumbnail needs (codec, pixel format, transfer, duration) with
 * a single ffprobe. Resolves to summarizeProbe's fields plus durationSecs,
 * with nulls where ffprobe could not tell.
 */
export function probeForThumbnail(input, timeoutMs = 10_000) {
  const empty = { ...summarizeProbe(null), durationSecs: null };
  return new Promise((resolve) => {
    let proc;
    try {
      proc = spawn('ffprobe', [
        '-v', 'error',
        '-select_streams', 'v',
        '-show_entries', 'stream=codec_type,codec_name,pix_fmt,color_transfer,height,field_order:stream_disposition=attached_pic:format=duration',
        '-of', 'json',
        input,
      ]);
    } catch {
      resolve(empty);
      return;
    }
    lowerPriority(proc, NICE_INTERACTIVE);
    let out = '';
    const timer = setTimeout(() => proc.kill(), timeoutMs);
    proc.stdout.on('data', (d) => (out += d));
    proc.on('error', () => {
      clearTimeout(timer);
      resolve(empty);
    });
    proc.on('close', () => {
      clearTimeout(timer);
      try {
        const data = JSON.parse(out);
        const durationSecs = parseFloat(data.format?.duration);
        resolve({ ...summarizeProbe(data), durationSecs: Number.isFinite(durationSecs) ? durationSecs : null });
      } catch {
        resolve(empty);
      }
    });
  });
}

/**
 * Write one frame of `input` at `seek` to `output`.
 *
 * Tries, in order and within one overall timeout: hardware keyframe-only,
 * hardware full decode, software keyframe-only, software full decode, and —
 * only if tone-mapping was on — software full decode without it. A hardware
 * attempt that errors skips the other hardware attempt; one that comes back
 * empty (no keyframe after the seek point) goes on to the full decode.
 *
 * @param {string} input
 * @param {string} output Image path; its extension picks the format
 * @param {object} options
 * @param {string} options.seek ffmpeg time, e.g. '00:01:05.000'
 * @param {number} options.size Longest edge, px
 * @param {number} options.quality
 * @param {object|null} options.probe summarizeProbe fields (codec, pixFmt, colorTransfer)
 * @param {number} options.timeoutMs For all attempts together
 * @param {(proc: import('child_process').ChildProcess) => (() => void)} [options.onSpawn]
 *   Called with each ffmpeg; returns a function called when it exits.
 * @param {() => boolean} [options.isCancelled] Checked between attempts
 */
export async function extractVideoThumbnail(input, output, { seek, size, quality, probe, timeoutMs, onSpawn, isCancelled }) {
  const deadline = Date.now() + timeoutMs;
  const toneMap = isHdr(probe) && (await hasFfmpegFilter('zscale'));
  const hw =
    defaultHwaccel() === 'vaapi' && hwFailures < HW_FAILURE_LIMIT && canHwDecode(probe) && (await hasVaapiDevice());

  const attempts = [
    ...(hw ? [{ hw: true, keyframesOnly: true }, { hw: true, keyframesOnly: false }] : []),
    { hw: false, keyframesOnly: true },
    { hw: false, keyframesOnly: false },
    // zscale is what is most likely to fail on an unusual stream; a washed-out
    // thumbnail beats none.
    ...(toneMap ? [{ hw: false, keyframesOnly: false, toneMap: false }] : []),
  ];

  let hwBroken = false;
  let lastError = null;
  for (const attempt of attempts) {
    if (attempt.hw && hwBroken) continue;
    if (isCancelled?.()) throw new Error('Cancelled');
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw lastError ?? new Error(`FFmpeg timeout after ${timeoutMs / 1000} seconds`);

    // A failed attempt can leave a partial image that a later attempt which
    // writes nothing would otherwise be judged by.
    await unlink(output).catch(() => {});
    const args = videoThumbnailArgs(input, output, {
      seek,
      size,
      quality,
      hw: attempt.hw,
      keyframesOnly: attempt.keyframesOnly,
      toneMap: attempt.toneMap ?? toneMap,
    });
    try {
      await runFfmpeg(args, remaining, onSpawn);
    } catch (err) {
      lastError = err;
      if (attempt.hw) {
        hwBroken = true;
        hwFailures++;
        if (hwFailures === HW_FAILURE_LIMIT) {
          console.warn(
            // ffmpeg's stderr is full of \r progress lines; flatten it so the
            // log shows the error instead of a line overwritten by them.
            `[videoThumbnail] VAAPI decode failed ${HW_FAILURE_LIMIT} times in a row; using software decode from now on. Last error: ${err.message.replace(/\s+/g, ' ').trim().slice(-300)}`,
          );
        }
      }
      continue;
    }
    if (attempt.hw) hwFailures = 0;
    // Exit 0 with nothing written: no keyframe at or after the seek point.
    const written = await stat(output).then((s) => s.size > 0, () => false);
    if (written) return;
    lastError = new Error('FFmpeg wrote no frame');
  }
  throw lastError ?? new Error('FFmpeg wrote no frame');
}

function runFfmpeg(args, timeoutMs, onSpawn) {
  return new Promise((resolve, reject) => {
    let proc;
    try {
      proc = spawn('ffmpeg', args);
    } catch (err) {
      reject(new Error(`FFmpeg spawn error: ${err.message}`));
      return;
    }
    lowerPriority(proc, NICE_INTERACTIVE);
    const untrack = onSpawn?.(proc);
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill();
    }, timeoutMs);

    proc.stderr.on('data', (d) => {
      // Only the tail matters for the error message.
      stderr = (stderr + d).slice(-4000);
    });
    proc.on('error', (err) => {
      clearTimeout(timer);
      untrack?.();
      reject(new Error(`FFmpeg spawn error: ${err.message}`));
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      untrack?.();
      if (timedOut) reject(new Error(`FFmpeg timeout after ${timeoutMs / 1000} seconds`));
      else if (code === 0) resolve();
      else reject(new Error(`FFmpeg exited with code ${code}: ${stderr}`));
    });
  });
}
