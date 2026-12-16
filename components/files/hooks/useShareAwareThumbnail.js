/** @format */

import { getThumbnailUrl, getShareThumbnailUrl, fileVersion } from '@/lib/api/files';
import { fileDir } from '@/lib/clientFileUtils';

export function useShareAwareThumbnail(file, currentPath, enabled, shareToken, sharePassword) {
  if (!enabled) return null;
  return shareToken
    ? getShareThumbnailUrl(shareToken, file.name, fileDir(file, currentPath), sharePassword, fileVersion(file))
    : getThumbnailUrl(file.id, currentPath, fileVersion(file));
}
