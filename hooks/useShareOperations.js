/** @format */

import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { FiFolder, FiFile, FiImage, FiVideo, FiBox } from 'react-icons/fi';
import { is3dFile, isImage, isVideo, fileDir } from '@/lib/clientFileUtils';
import { useShareOrDownload } from '@/hooks/useShareOrDownload';
import { useCreateShareFolder, useDeleteShareFile, useRenameShareFile, useMoveShareFiles, useUploadShareFile } from '@/lib/api/publicShares';
import { useTranslation } from '@/components/LanguageProvider';

/**
 * useShareOperations - File and folder operations for public shares
 * Mirrors useFileHandlers.js + useFileOperations.js patterns
 */
export function useShareOperations({
  token,
  sharePassword,
  currentSubPath,
  setCurrentSubPath,
  setTypeFilter,
  setPathHistory,
  setHistoryIndex,
  pathHistory,
  historyIndex,
  setCreatingFolder,
  setNewFolderName,
  newFolderName,
  setDeletingFile,
  setRenamingFile,
  setNewFileName,
  setProcessingFile,
  setViewerFile,
  viewerFile,
  viewableFiles,
  setContextMenu,
  setSelectedContextFile,
  setUploadingFiles,
  addNotification,
  allowEditing,
  setIsDragging,
}) {
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const { handleShareOrDownload } = useShareOrDownload();

  // React Query mutations for share operations
  const createFolderMutation = useCreateShareFolder();
  const deleteFileMutation = useDeleteShareFile();
  const renameFileMutation = useRenameShareFile();
  const moveFilesMutation = useMoveShareFiles();
  const uploadFileMutation = useUploadShareFile();

  const refreshListing = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['share-files', token] });
    queryClient.invalidateQueries({ queryKey: ['share', token] });
  }, [queryClient, token]);

  // ============ Folder Creation ============
  const initiateCreateFolder = useCallback(() => {
    if (!allowEditing) {
      addNotification('error', t('notify.uploadsNotAllowed'));
      return;
    }
    setCreatingFolder(true);
    setNewFolderName(t('files.newFolder'));
  }, [allowEditing, setCreatingFolder, setNewFolderName, addNotification, t]);

  const cancelCreateFolder = useCallback(() => {
    setCreatingFolder(false);
    setNewFolderName('');
  }, [setCreatingFolder, setNewFolderName]);

  const confirmCreateFolder = useCallback(
    async (folderNameParam) => {
      const folderName = folderNameParam || newFolderName;
      if (!folderName || !folderName.trim()) {
        cancelCreateFolder();
        return;
      }

      setProcessingFile('creating-folder');
      createFolderMutation.mutate(
        { token, sharePassword, folderName, currentSubPath },
        {
          onSuccess: () => {
            setCreatingFolder(false);
            setNewFolderName('');
            setProcessingFile(null);
            addNotification('success', t('notify.folderCreated'));
            refreshListing();
          },
          onError: (error) => {
            console.error('Create folder error:', error);
            addNotification('error', error.response?.data?.error || error.message || t('notify.folderCreateFailed'), t('notify.titles.error'));
            setProcessingFile(null);
          },
        }
      );
    },
    [token, sharePassword, currentSubPath, newFolderName, setCreatingFolder, setNewFolderName, setProcessingFile, addNotification, cancelCreateFolder, refreshListing, t],
  );

  // ============ File Deletion ============
  const initiateDelete = useCallback(
    (file, closeContextMenu) => {
      if (!file || !file.name) {
        console.error('initiateDelete: Invalid file object', file);
        addNotification('error', t('notify.cannotDeleteInvalid'));
        return;
      }
      setDeletingFile(file);
      if (closeContextMenu) closeContextMenu();
    },
    [setDeletingFile, addNotification, t],
  );

  const cancelDelete = useCallback(() => {
    setDeletingFile(null);
  }, [setDeletingFile]);

  const confirmDelete = useCallback(
    async (deletingFile) => {
      if (!deletingFile || !deletingFile.name) {
        console.error('confirmDelete: Invalid file object', deletingFile);
        addNotification('error', t('notify.cannotDeleteFileInvalid'));
        setDeletingFile(null);
        return;
      }

      setProcessingFile(deletingFile.id);
      deleteFileMutation.mutate(
        { token, sharePassword, fileName: deletingFile.name, currentSubPath: fileDir(deletingFile, currentSubPath) },
        {
          onSuccess: () => {
            setDeletingFile(null);
            setProcessingFile(null);
            addNotification('success', deletingFile.isDirectory ? t('notify.folderDeleted') : t('notify.fileDeleted'));
            refreshListing();
          },
          onError: (error) => {
            console.error('Delete error:', error);
            addNotification('error', error.response?.data?.error || error.message || t('notify.deleteFailed'), t('notify.titles.deleteError'));
            setDeletingFile(null);
            setProcessingFile(null);
          },
        }
      );
    },
    [token, sharePassword, currentSubPath, setDeletingFile, setProcessingFile, addNotification, refreshListing, t],
  );

  // ============ File Rename ============
  const initiateRename = useCallback(
    (file, closeContextMenu) => {
      if (!file || !file.name) {
        console.error('initiateRename: Invalid file object', file);
        addNotification('error', t('notify.cannotRenameInvalid'));
        return;
      }
      setRenamingFile(file);
      setNewFileName(file.name);
      if (closeContextMenu) closeContextMenu();
    },
    [setRenamingFile, setNewFileName, addNotification, t],
  );

  const cancelRename = useCallback(() => {
    setRenamingFile(null);
    setNewFileName('');
  }, [setRenamingFile, setNewFileName]);

  const confirmRename = useCallback(
    async (renamingFile, newFileName) => {
      if (!renamingFile || !renamingFile.name) {
        console.error('confirmRename: Invalid file object', renamingFile);
        addNotification('error', t('notify.cannotRenameFileInvalid'));
        setRenamingFile(null);
        setNewFileName('');
        return;
      }
      if (!newFileName.trim() || newFileName === renamingFile.name) {
        cancelRename();
        return;
      }

      setProcessingFile(renamingFile.id);
      renameFileMutation.mutate(
        { token, sharePassword, oldName: renamingFile.name, newName: newFileName, currentSubPath: fileDir(renamingFile, currentSubPath) },
        {
          onSuccess: () => {
            setRenamingFile(null);
            setNewFileName('');
            setProcessingFile(null);
            addNotification('success', t('notify.fileRenamed'));
            refreshListing();
          },
          onError: (error) => {
            console.error('Rename error:', error);
            addNotification('error', error.response?.data?.error || error.message || t('notify.renameFailed'), t('notify.titles.renameError'));
            setRenamingFile(null);
            setProcessingFile(null);
          },
        }
      );
    },
    [token, sharePassword, currentSubPath, setRenamingFile, setNewFileName, setProcessingFile, addNotification, cancelRename, refreshListing, t],
  );

  // ============ Move Files/Folders ============
  const moveFiles = useCallback(
    async (items, destinationPath) => {
      if (!allowEditing) {
        addNotification('error', t('notify.uploadsNotAllowed'));
        return false;
      }

      if (!items || items.length === 0) {
        addNotification('error', t('notify.noItemsSelected'));
        return false;
      }

      setProcessingFile('moving');
      return new Promise((resolve) => {
        moveFilesMutation.mutate(
          { token, sharePassword, items, sourcePath: currentSubPath, destinationPath },
          {
            onSuccess: () => {
              setProcessingFile(null);
              addNotification('success', t('notify.movedItems', { count: items.length }));
              refreshListing();
              resolve(true);
            },
            onError: (error) => {
              console.error('Move error:', error);
              addNotification('error', error.response?.data?.error || error.message || t('notify.failedMoveItems'), t('notify.titles.moveError'));
              setProcessingFile(null);
              resolve(false);
            },
          }
        );
      });
    },
    [token, sharePassword, currentSubPath, allowEditing, setProcessingFile, addNotification, refreshListing, t],
  );

  // ============ File Upload ============
  const handleUpload = useCallback(
    async (files) => {
      if (!allowEditing) {
        addNotification('error', t('notify.uploadsNotAllowed'));
        return;
      }

      for (const file of files) {
        const uploadId = Date.now() + Math.random();

        setUploadingFiles((prev) => [
          ...prev,
          {
            id: uploadId,
            fileName: file.name,
            progress: 0,
            status: 'uploading',
          },
        ]);

        // mutateAsync (not mutate + per-call callbacks): TanStack only fires per-call
        // callbacks for the latest mutate() call, so concurrent uploads got stuck
        uploadFileMutation
          .mutateAsync({ token, sharePassword, file, currentSubPath })
          .then(() => {
            setUploadingFiles((prev) => prev.map((u) => (u.id === uploadId ? { ...u, status: 'success', progress: 100 } : u)));

            setTimeout(() => {
              setUploadingFiles((prev) => prev.filter((u) => u.id !== uploadId));
            }, 2000);

            addNotification('success', t('notify.fileUploaded', { name: file.name }));
            refreshListing();
          })
          .catch((error) => {
            console.error('Upload error:', error);
            setUploadingFiles((prev) => prev.map((u) => (u.id === uploadId ? { ...u, status: 'error', error: error.message } : u)));
            addNotification('error', t('notify.uploadFailedFor', { name: file.name }), t('notify.titles.uploadError'));
          });
      }
    },
    [token, sharePassword, currentSubPath, allowEditing, setUploadingFiles, addNotification, refreshListing, t, uploadFileMutation],
  );

  const handleUploadFromInput = useCallback(
    async (e) => {
      const files = Array.from(e.target.files || []);
      // Reset so picking the same file again still fires onChange
      e.target.value = '';
      if (files.length === 0) return;
      await handleUpload(files);
    },
    [handleUpload],
  );

  // ============ Download ============
  const handleDownload = useCallback(
    async (file) => {
      if (!file || !file.name) return;

      // Construct the path parameter: subdirectory/filename
      const dir = fileDir(file, currentSubPath);
      const filePath = dir ? `${dir}/${file.name}` : file.name;

      const params = new URLSearchParams();
      params.append('path', filePath);
      if (sharePassword) {
        params.append('pwd', sharePassword);
      }

      // Construct download URL - for shares, we need to download via the public API
      const downloadUrl = `/api/public/${token}/download?${params.toString()}`;
      await handleShareOrDownload(downloadUrl, file.name);
    },
    [token, sharePassword, currentSubPath, handleShareOrDownload],
  );

  // ============ Navigation ============
  const navigateToSubFolder = useCallback(
    (folderName) => {
      const newPath = currentSubPath ? `${currentSubPath}/${folderName}` : folderName;
      // Truncate any forward history and add new path
      const newHistory = [...pathHistory.slice(0, historyIndex + 1), newPath];
      setPathHistory(newHistory);
      setHistoryIndex(newHistory.length - 1);
      setCurrentSubPath(newPath);
    },
    [currentSubPath, pathHistory, historyIndex, setPathHistory, setHistoryIndex, setCurrentSubPath],
  );

  const navigateUp = useCallback(() => {
    if (!currentSubPath) return;
    const parts = currentSubPath.split('/');
    const newPath = parts.slice(0, -1).join('/');
    const newHistory = [...pathHistory.slice(0, historyIndex + 1), newPath];
    setPathHistory(newHistory);
    setHistoryIndex(newHistory.length - 1);
    setCurrentSubPath(newPath);
  }, [currentSubPath, pathHistory, historyIndex, setPathHistory, setHistoryIndex, setCurrentSubPath]);

  const navigateToBreadcrumb = useCallback(
    (index) => {
      const pathParts = currentSubPath ? currentSubPath.split('/') : [];
      const targetPath = index === 0 ? '' : pathParts.slice(0, index).join('/');

      const newHistory = [...pathHistory.slice(0, historyIndex + 1), targetPath];
      setPathHistory(newHistory);
      setHistoryIndex(newHistory.length - 1);
      setCurrentSubPath(targetPath);
    },
    [currentSubPath, pathHistory, historyIndex, setPathHistory, setHistoryIndex, setCurrentSubPath],
  );

  // From a type-filtered list to the folder a file sits in
  const openFileLocation = useCallback(
    (file) => {
      const newPath = fileDir(file, currentSubPath);
      const newHistory = [...pathHistory.slice(0, historyIndex + 1), newPath];
      setPathHistory(newHistory);
      setHistoryIndex(newHistory.length - 1);
      setCurrentSubPath(newPath);
      setTypeFilter('');
    },
    [currentSubPath, pathHistory, historyIndex, setPathHistory, setHistoryIndex, setCurrentSubPath, setTypeFilter],
  );

  // ============ Media Viewer ============
  const openMediaViewer = useCallback(
    (file) => {
      setViewerFile(file);
    },
    [setViewerFile],
  );

  const selectViewerFile = useCallback(
    (file) => {
      setViewerFile(file);
    },
    [setViewerFile],
  );

  const closeMediaViewer = useCallback(() => {
    setViewerFile(null);
  }, [setViewerFile]);

  const navigateViewer = useCallback(
    (direction) => {
      if (!viewerFile || viewableFiles.length === 0) return;

      const currentIndex = viewableFiles.findIndex((f) => f.id === viewerFile.id);
      let newIndex;

      if (direction === 'next') {
        newIndex = currentIndex + 1;
      } else {
        newIndex = currentIndex - 1;
      }

      // Clamp at boundaries instead of wrapping
      if (newIndex < 0 || newIndex >= viewableFiles.length) return;

      setViewerFile(viewableFiles[newIndex]);
    },
    [viewerFile, viewableFiles, setViewerFile],
  );

  // Keyboard navigation is owned by MediaViewer, which knows when a key
  // belongs to a text field, a focused video or fullscreen — same as the
  // signed-in files view (see useMediaViewer in useFileOperations.js).

  // ============ Drag & Drop ============
  const handleDragOver = useCallback(
    (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!allowEditing) return;
      setIsDragging(true);
    },
    [allowEditing, setIsDragging],
  );

  const handleDragLeave = useCallback(
    (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!allowEditing) return;
      if (e.currentTarget === e.target) {
        setIsDragging(false);
      }
    },
    [allowEditing, setIsDragging],
  );

  const handleDropEvent = useCallback(
    (e) => {
      e.preventDefault();
      e.stopPropagation();
      setIsDragging(false);
      if (!allowEditing) return;

      const files = Array.from(e.dataTransfer.files);
      if (files.length === 0) return;

      handleUpload(files);
    },
    [handleUpload, allowEditing, setIsDragging],
  );

  // ============ Context Menu ============
  const handleContextMenu = useCallback(
    (e, file) => {
      e.preventDefault();
      setSelectedContextFile(file);
      setContextMenu({
        x: e.pageX,
        y: e.pageY,
      });
    },
    [setContextMenu, setSelectedContextFile],
  );

  const closeContextMenu = useCallback(() => {
    setContextMenu(null);
    setSelectedContextFile(null);
  }, [setContextMenu, setSelectedContextFile]);

  // ============ Utilities ============
  const getFileIcon = useCallback((file) => {
    if (file.isDirectory) return <FiFolder className="text-blue-500" size={24} />;
    if (is3dFile(file.name)) return <FiBox className="text-orange-500" size={24} />;
    if (isImage(file.name)) return <FiImage className="text-green-500" size={24} />;
    if (isVideo(file.name)) return <FiVideo className="text-purple-500" size={24} />;
    return <FiFile className="text-gray-500" size={24} />;
  }, []);

  const formatFileSize = useCallback((bytes) => {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(Number(bytes)) / Math.log(k));
    return Math.round((Number(bytes) / Math.pow(k, i)) * 100) / 100 + ' ' + sizes[i];
  }, []);

  return {
    // Folder operations
    initiateCreateFolder,
    cancelCreateFolder,
    confirmCreateFolder,

    // Delete operations
    initiateDelete,
    cancelDelete,
    confirmDelete,

    // Rename operations
    initiateRename,
    cancelRename,
    confirmRename,

    // Upload operations
    handleUpload,
    handleUploadFromInput,

    // Move operations
    moveFiles,

    // Download operations
    handleDownload,

    // Navigation
    navigateToSubFolder,
    navigateUp,
    navigateToBreadcrumb,
    openFileLocation,

    // Media viewer
    openMediaViewer,
    closeMediaViewer,
    navigateViewer,
    selectViewerFile,

    // Drag & drop
    handleDragOver,
    handleDragLeave,
    handleDropEvent,

    // Context menu
    handleContextMenu,
    closeContextMenu,

    // Utilities
    getFileIcon,
    formatFileSize,
  };
}
