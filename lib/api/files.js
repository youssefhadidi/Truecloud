/** @format */

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import axios from '@/lib/axiosConfig';
import { appendFolderPinToUrl } from '@/lib/folderPinStore';
import { thumbnailRevision } from '@/lib/thumbnailRevision.mjs';

/**
 * Query options for a folder listing, shared by useFiles and the hover
 * prefetch so both fill the same cache entry.
 */
export function filesQueryOptions(currentPath) {
  return {
    queryKey: ['files', currentPath],
    queryFn: async () => {
      const response = await axios.get(`/api/files?path=${encodeURIComponent(currentPath)}`);
      return {
        files: response.data.files || [],
        downloads: response.data.downloads || [],
      };
    },
  };
}

/**
 * Hook to fetch files and downloads from a specific path
 * Returns both files and downloads in a single request to /api/files
 */
export function useFiles(currentPath, enabled = true) {
  const { data, isPending, isFetching, ...rest } = useQuery({
    ...filesQueryOptions(currentPath),
    enabled,
  });

  // Only show loading state on initial load, not on background refetches
  const isLoading = isPending && !data;

  return {
    files: data?.files || [],
    downloads: data?.downloads || [],
    isPending,
    isFetching,
    isLoading,
    ...rest,
  };
}

/**
 * Hook to create a new folder
 */
export function useCreateFolder(currentPath) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (folderName) => {
      const response = await axios.post('/api/files/mkdir', {
        name: folderName,
        path: currentPath,
      });
      return response.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['files', currentPath] });
    },
  });
}

/**
 * Hook to upload a file. Doesn't refresh the listing itself: callers upload in
 * batches and refresh once per batch (the file-change WebSocket event also
 * refreshes it as each file lands).
 */
export function useUploadFile(onProgress) {
  return useMutation({
    mutationFn: async ({ file, uploadId, path }) => {
      const formData = new FormData();
      formData.append('file', file, file?.name);

      // Progress events fire far more often than the rounded % changes;
      // only report actual changes so the transfer panel isn't re-rendered
      // on every event.
      let lastProgress = -1;

      const response = await axios.post(`/api/files/upload?path=${encodeURIComponent(path)}`, formData, {
        headers: {
          Accept: 'application/json',
        },
        timeout: 30 * 60 * 1000,
        onUploadProgress: (event) => {
          if (event.total && onProgress) {
            const progress = Math.round((event.loaded / event.total) * 100);
            if (progress === lastProgress) return;
            lastProgress = progress;
            onProgress(uploadId, progress);
          }
        },
      });

      return response.data;
    },
  });
}

/**
 * Hook to delete a file or folder (moves to trash, or permanently deletes if in trash)
 */
export function useDeleteFile(currentPath) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (fileId) => {
      const response = await axios.delete(`/api/files?id=${fileId}&path=${encodeURIComponent(currentPath)}`);
      return response.data;
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['files', currentPath] });
      // If moved to trash, also invalidate trash folder
      if (data.movedToTrash) {
        queryClient.invalidateQueries({ queryKey: ['files', 'trash'] });
      }
    },
  });
}

/**
 * Hook to restore a file from trash
 */
export function useRestoreFile(currentPath) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (fileId) => {
      const response = await axios.post(`/api/files/restore?id=${fileId}&path=${encodeURIComponent(currentPath)}`);
      return response.data;
    },
    onSuccess: (data) => {
      // Invalidate current trash folder view
      queryClient.invalidateQueries({ queryKey: ['files', currentPath] });
      // Invalidate the restored location
      if (data.restoredTo !== undefined) {
        queryClient.invalidateQueries({ queryKey: ['files', data.restoredTo] });
      }
      // Invalidate root if restored to root
      queryClient.invalidateQueries({ queryKey: ['files', ''] });
    },
  });
}

/**
 * Hook to rename a file or folder
 */
export function useRenameFile(currentPath) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ fileId, newName }) => {
      const response = await axios.patch(`/api/files?id=${fileId}&path=${encodeURIComponent(currentPath)}`, {
        newName,
      });
      return response.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['files', currentPath] });
    },
  });
}

/**
 * Hook to move files or folders
 */
export function useMoveFiles() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ items, sourcePath, destinationPath }) => {
      const response = await axios.post('/api/files/move', {
        items,
        sourcePath,
        destinationPath,
      });
      return response.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['files'] });
    },
  });
}
/**
 * Hook to fetch only folders from a specific path
 * Used for move/copy dialogs
 */
export function useFolders(path) {
  return useQuery({
    queryKey: ['folders', path],
    queryFn: async () => {
      const response = await axios.get(`/api/files?path=${encodeURIComponent(path)}`);
      const allFiles = response.data.files || [];
      return allFiles.filter((file) => file.isDirectory);
    },
  });
}

/**
 * Identify one version of a file for cache-busting media URLs: its size and
 * mtime, as the listing reports them. A URL carrying it may be cached by the
 * browser indefinitely (see mediaCacheControl in lib/httpRange.js); '' when the
 * caller's file object doesn't have them, which makes the browser revalidate.
 */
export function fileVersion(file) {
  if (file?.size == null || !file?.updatedAt) return '';
  const mtime = new Date(file.updatedAt).getTime();
  return Number.isFinite(mtime) ? `${file.size}-${mtime}` : '';
}

/**
 * Get the URL for a thumbnail (generates on-demand server-side)
 * Returns null if fileId is missing
 */
/**
 * A thumbnail URL's `v`: the file's version, plus the thumbnail revision for
 * videos (lib/thumbnailRevision.mjs). The URL is cached as immutable, so a
 * thumbnail regenerated differently has to come from a different URL. Without
 * a file version there is no `v`, and the route's ETag does the same job.
 */
function thumbnailUrlVersion(version, fileName) {
  if (!version) return '';
  const rev = thumbnailRevision(fileName);
  return rev ? `${version}.t${rev}` : version;
}

export function getThumbnailUrl(fileId, filePath = '', version = '') {
  if (!fileId) return null;
  const fileVersion = thumbnailUrlVersion(version, fileId);
  const v = fileVersion ? `&v=${encodeURIComponent(fileVersion)}` : '';
  // <img src> can't carry the X-Folder-Pins header, so embed the PIN as a
  // query param when this thumbnail lives inside a passcode-locked folder.
  return appendFolderPinToUrl(
    `/api/files/thumbnail/${encodeURIComponent(fileId)}?path=${encodeURIComponent(filePath || '')}${v}`,
    filePath || '',
  );
}

/**
 * Get the URL for a share thumbnail (generates on-demand server-side)
 * Returns null if shareToken or fileName is missing
 */
export function getShareThumbnailUrl(shareToken, fileName, filePath = '', sharePassword = '', version = '') {
  if (!shareToken || !fileName) return null;
  const params = new URLSearchParams();
  params.append('file', fileName);
  if (filePath) {
    params.append('path', filePath);
  }
  if (sharePassword) {
    params.append('pwd', sharePassword);
  }
  if (version) {
    params.append('v', thumbnailUrlVersion(version, fileName));
  }
  return `/api/public/${shareToken}/thumbnail?${params.toString()}`;
}

/**
 * Hook to fetch user's shares
 */
export function useShares() {
  return useQuery({
    queryKey: ['shares'],
    queryFn: async () => {
      const response = await axios.get('/api/shares');
      return response.data.shares || [];
    },
  });
}

// Module-level so React Query can memoize its result: an inline select is a new
// function each render, so it re-runs and hands the grid a new Set every time.
function selectSharedPaths(shares) {
  return new Set(shares.map((s) => `${s.path}/${s.fileName}`.replace(/\/+/g, '/')));
}

/**
 * Hook to fetch shares for the current path (to show share indicators)
 */
export function usePathShares() {
  return useQuery({
    queryKey: ['shares'],
    queryFn: async () => {
      const response = await axios.get('/api/shares');
      return response.data.shares || [];
    },
    select: selectSharedPaths,
  });
}

/**
 * Hook to check if a specific file is shared
 */
export function useFileShare(path, fileName) {
  return useQuery({
    queryKey: ['fileShare', path, fileName],
    queryFn: async () => {
      const response = await axios.get(`/api/shares?path=${encodeURIComponent(path)}&fileName=${encodeURIComponent(fileName)}`);
      return response.data.share || null;
    },
    enabled: !!fileName,
  });
}

/**
 * Hook to fetch uploaders of a private-uploads share (grouped by email)
 */
export function useShareUploads(shareId, enabled = true) {
  return useQuery({
    queryKey: ['shareUploads', shareId],
    queryFn: async () => {
      const response = await axios.get(`/api/shares/${shareId}/uploads`);
      return response.data.uploaders || [];
    },
    enabled: !!shareId && enabled,
  });
}

/**
 * Hook to create a share
 */
export function useCreateShare() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (shareData) => {
      const response = await axios.post('/api/shares', shareData);
      return response.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['shares'] });
      queryClient.invalidateQueries({ queryKey: ['fileShare'] });
    },
  });
}

/**
 * Hook to update a share
 */
export function useUpdateShare() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ shareId, data }) => {
      const response = await axios.patch(`/api/shares/${shareId}`, data);
      return response.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['shares'] });
      queryClient.invalidateQueries({ queryKey: ['fileShare'] });
    },
  });
}

/**
 * Hook to delete a share
 */
export function useDeleteShare() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (shareId) => {
      await axios.delete(`/api/shares/${shareId}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['shares'] });
      queryClient.invalidateQueries({ queryKey: ['fileShare'] });
    },
  });
}

/**
 * Helper function to fetch folders (for use in queryClient.fetchQuery)
 * Returns only directories from a path
 */
export async function fetchFoldersHelper(path) {
  const response = await axios.get(`/api/files?path=${encodeURIComponent(path)}`);
  const allFiles = response.data.files || [];
  return allFiles.filter((file) => file.isDirectory);
}
