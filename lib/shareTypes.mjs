/** @format */

import { categorize } from './storageCategories.js';

/**
 * File-type filters of the public share page, in display order. Used by the
 * page (chips, `?type=` in its URL) and by the listing route (what to collect).
 */
export const SHARE_TYPES = ['media', 'image', 'video', 'audio', 'document', '3d', 'archive'];

const CATEGORIES = {
  media: ['image', 'video'],
  image: ['image'],
  video: ['video'],
  audio: ['audio'],
  document: ['pdf', 'xlsx', 'documents'],
  '3d': ['3d'],
  archive: ['archives'],
};

// Spreadsheets the storage report counts as code, or doesn't know.
const EXTRA_DOCUMENTS = ['csv', 'tsv', 'ods', 'numbers'];

export function isShareType(value) {
  return SHARE_TYPES.includes(value);
}

/** Whether a file name belongs to one of SHARE_TYPES. */
export function matchesShareType(name, type) {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return false;
  const ext = name.slice(dot + 1).toLowerCase();
  if (type === 'document' && EXTRA_DOCUMENTS.includes(ext)) return true;
  return CATEGORIES[type].includes(categorize(ext));
}
