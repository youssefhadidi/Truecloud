/** @format */

/**
 * Revision of how video thumbnails are made. Bump it when a change alters what
 * an existing video thumbnail should look like, so the old ones are replaced
 * instead of served forever. It goes into all three places one could be kept:
 *
 * - the on-disk key (lib/thumbnailKey.mjs): a new file is generated
 * - the URL's `v` (lib/api/files.js): browsers cached the old URL as immutable
 * - the ETag (thumbnail routes): for URLs without `v`, a revalidation would
 *   otherwise get 304 and keep the old image
 *
 * Image and PDF thumbnails are unaffected, so they are not regenerated.
 *
 * History: 2 — HDR (HLG / PQ) tone-mapped to SDR; was grey and washed out.
 *
 * No Node imports: lib/api/files.js runs in the browser.
 */

import { VIDEO_EXTENSIONS } from './extensions.mjs';

export const VIDEO_THUMBNAIL_REVISION = 2;

/** The revision that applies to `fileName`'s thumbnail, or 0 for none. */
export function thumbnailRevision(fileName) {
  const dot = typeof fileName === 'string' ? fileName.lastIndexOf('.') : -1;
  if (dot < 0) return 0;
  return VIDEO_EXTENSIONS.includes(fileName.slice(dot).toLowerCase()) ? VIDEO_THUMBNAIL_REVISION : 0;
}

/** `etag` with `fileName`'s thumbnail revision folded in. */
export function withThumbnailRevision(etag, fileName) {
  const rev = thumbnailRevision(fileName);
  return rev ? etag.replace(/"$/, `-t${rev}"`) : etag;
}
