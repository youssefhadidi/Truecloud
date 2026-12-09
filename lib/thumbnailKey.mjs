/** @format */

import { createHash } from 'node:crypto';
import { thumbnailRevision } from './thumbnailRevision.mjs';

/**
 * Path-independent thumbnail identity: hash of file name + byte size.
 * Stable across folder rename and move because it ignores the parent path.
 * Video thumbnails also carry their generation revision (see
 * lib/thumbnailRevision.mjs), so a change in how they are made yields new
 * files rather than serving the old ones.
 * @param {string} fileName - The file's own name (not the full path)
 * @param {number|bigint} fileSize - The file's size in bytes
 * @returns {string} 64-char hex digest used as the thumbnail filename stem
 */
export function thumbnailKey(fileName, fileSize) {
  const rev = thumbnailRevision(fileName);
  return createHash('sha256')
    .update(rev ? `${fileName}:${fileSize}:r${rev}` : `${fileName}:${fileSize}`)
    .digest('hex');
}
