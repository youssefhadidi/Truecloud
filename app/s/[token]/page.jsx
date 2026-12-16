/** @format */

'use client';

import { use, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  FiLock, FiFile, FiFolder, FiUpload, FiDownload, FiGrid, FiList,
  FiHome, FiChevronRight, FiCheckSquare, FiSquare, FiTrash2, FiMail, FiEye,
  FiImage, FiVideo, FiMusic, FiFileText, FiBox, FiPackage, FiPlayCircle,
} from 'react-icons/fi';
import { useSharePage } from '@/hooks/useSharePage';
import { useShareOperations } from '@/hooks/useShareOperations';
import { fileDir, formatFileSize } from '@/lib/clientFileUtils';
import { isViewableFile } from '@/lib/getFileType';
import { SHARE_TYPES } from '@/lib/shareTypes.mjs';
import {
  useShare, useShareFiles, useShareFilesByType, useDeleteShareFile, useIdentifyShare, useClearShareIdentity,
} from '@/lib/api/publicShares';
import Btn from '@/components/ui/Btn';
import IconBtn from '@/components/ui/IconBtn';
import Divider from '@/components/ui/Divider';
import Spinner from '@/components/ui/Spinner';
import { useTranslation } from '@/components/LanguageProvider';

// Lazy load heavy components
const MediaViewer = lazy(() => import('@/components/files/MediaViewer'));
const ContextMenu = lazy(() => import('@/components/files/ContextMenu'));
const ShareGrid = lazy(() => import('@/components/files/ShareGrid'));
const ShareList = lazy(() => import('@/components/files/ShareList'));

function LoadingPanel({ label = 'Loading…' }) {
  return (
    <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 12, color: 'var(--text-3)' }}>
      <Spinner size={28} color="var(--accent)" borderColor="var(--border)" thickness={3} />
      <p style={{ fontSize: 13 }}>{label}</p>
    </div>
  );
}

function EmptyState({ label }) {
  return (
    <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 12, color: 'var(--text-3)' }}>
      <FiFolder size={36} />
      <p style={{ fontSize: 14, fontWeight: 600 }}>{label}</p>
    </div>
  );
}

const NO_FILES = [];

const TYPE_ICONS = {
  media: FiPlayCircle,
  image: FiImage,
  video: FiVideo,
  audio: FiMusic,
  document: FiFileText,
  '3d': FiBox,
  archive: FiPackage,
};

/** Switches between browsing folders ('') and one type of file across all subfolders. */
function TypeFilter({ value, onChange }) {
  const { t } = useTranslation();
  return (
    <div
      role="group"
      aria-label={t('sharePage.filterLabel')}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        padding: '8px 16px',
        flexShrink: 0,
        overflowX: 'auto',
        background: 'var(--surface)',
        borderBottom: '1px solid var(--border)',
      }}
    >
      {['', ...SHARE_TYPES].map((type) => {
        const Icon = type ? TYPE_ICONS[type] : FiFolder;
        const active = value === type;
        return (
          <button
            key={type}
            type="button"
            aria-pressed={active}
            title={type ? t('sharePage.filterHint') : undefined}
            onClick={() => onChange(type)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              flexShrink: 0,
              height: 28,
              padding: '0 12px',
              fontSize: 12,
              fontWeight: 500,
              fontFamily: 'inherit',
              whiteSpace: 'nowrap',
              borderRadius: 99,
              border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
              background: active ? 'var(--accent)' : 'var(--surface)',
              color: active ? '#fff' : 'var(--text-2)',
              cursor: 'pointer',
              transition: 'all 120ms',
            }}
          >
            <Icon size={13} />
            {t(`sharePage.types.${type || 'folders'}`)}
          </button>
        );
      })}
    </div>
  );
}

export default function SharePage({ params }) {
  const { token } = use(params);
  const { t } = useTranslation();
  const fileInputRef = useRef(null);
  const [password, setPassword] = useState('');
  const [submittedPassword, setSubmittedPassword] = useState('');
  const [shareFiles, setShareFiles] = useState(NO_FILES);
  const [bulkDeleteConfirming, setBulkDeleteConfirming] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [email, setEmail] = useState('');
  // A single-file share opens straight into the viewer; closing it drops back
  // to the file card, which can reopen it.
  const [singleViewerOpen, setSingleViewerOpen] = useState(true);
  // Fetch share metadata
  const {
    data: shareResponse,
    isLoading: loading,
    error: shareError,
  } = useShare(token, submittedPassword);

  // Private-uploads shares need a visitor email before anything is listed
  const needsEmail = !!shareResponse?.privateUploads && !shareResponse?.uploaderEmail;
  const identifyMutation = useIdentifyShare();
  const clearIdentityMutation = useClearShareIdentity();

  // A single-file share is shown as a one-file folder so it gets the exact
  // viewer (and viewer URLs) a file inside a shared folder gets.
  const singleFile = useMemo(
    () =>
      shareResponse && !shareResponse.isDirectory && shareResponse.fileName
        ? { id: shareResponse.fileName, name: shareResponse.fileName, size: shareResponse.size, updatedAt: shareResponse.updatedAt }
        : null,
    [shareResponse],
  );
  const singleFileList = useMemo(() => (singleFile ? [singleFile] : []), [singleFile]);
  const closeSingleViewer = useCallback(() => setSingleViewerOpen(false), []);
  const noopSelect = useCallback(() => {}, []);

  // Use share hooks for state management
  const shareData = useMemo(
    () => (shareResponse ? { ...shareResponse, files: shareFiles } : null),
    [shareResponse, shareFiles],
  );
  const shareState = useSharePage(token, shareData);
  const { typeFilter } = shareState;

  // Fetch the folder's entries or, with a type filter on, every file of that
  // type in the folder and its subfolders
  const canList = !!shareResponse && !shareResponse.requiresPassword && !!shareResponse.isDirectory && !needsEmail;
  const folderQuery = useShareFiles(token, submittedPassword, shareState.currentSubPath, canList && !typeFilter);
  const typeQuery = useShareFilesByType(token, submittedPassword, shareState.currentSubPath, typeFilter, canList);
  const listing = typeFilter ? typeQuery : folderQuery;
  const listedFiles = (typeFilter ? typeQuery.data?.files : folderQuery.data) ?? NO_FILES;

  // Layout effect: the new folder must never be painted with the previous
  // one's files, nor as empty
  useLayoutEffect(() => {
    setShareFiles(listedFiles);
  }, [listedFiles]);

  // Create operations hook
  const operations = useShareOperations({
    token,
    sharePassword: submittedPassword,
    currentSubPath: shareState.currentSubPath,
    setCurrentSubPath: shareState.setCurrentSubPath,
    setTypeFilter: shareState.setTypeFilter,
    setPathHistory: shareState.setPathHistory,
    setHistoryIndex: shareState.setHistoryIndex,
    pathHistory: shareState.pathHistory,
    historyIndex: shareState.historyIndex,
    setCreatingFolder: shareState.setCreatingFolder,
    setNewFolderName: shareState.setNewFolderName,
    newFolderName: shareState.newFolderName,
    setDeletingFile: shareState.setDeletingFile,
    setRenamingFile: shareState.setRenamingFile,
    setNewFileName: shareState.setNewFileName,
    setProcessingFile: shareState.setProcessingFile,
    setViewerFile: shareState.setViewerFile,
    viewerFile: shareState.viewerFile,
    viewableFiles: shareState.viewableFiles,
    setContextMenu: shareState.setContextMenu,
    setSelectedContextFile: shareState.setSelectedContextFile,
    setUploadingFiles: shareState.setUploadingFiles,
    addNotification: shareState.addNotification,
    allowEditing: shareResponse?.allowEditing ?? false,
    setIsDragging: shareState.setIsDragging,
  });

  const selectedFileSet = useMemo(() => new Set(shareState.selectedFiles), [shareState.selectedFiles]);
  const lastSelectedRef = useRef(null);

  const deleteShareFileMutation = useDeleteShareFile();

  // Reset bulk-delete confirmation and selection anchor when selection mode is toggled off
  useEffect(() => {
    if (!shareState.selectionMode) {
      setBulkDeleteConfirming(false);
      lastSelectedRef.current = null;
    }
  }, [shareState.selectionMode]);

  const selectableFiles = useMemo(
    () => shareState.sortedFilteredFiles || [],
    [shareState.sortedFilteredFiles],
  );
  const allSelected =
    selectableFiles.length > 0 && shareState.selectedFiles.length >= selectableFiles.length;

  // Ctrl/Cmd-click toggles a single item; Shift-click selects a contiguous range.
  // Any selection auto-enters selection mode (mirrors the authenticated files view).
  const toggleSelection = useCallback((file, mods = {}) => {
    const { ctrl = false, shift = false } = mods;
    const ids = shareState.selectedFiles;

    if (shift && lastSelectedRef.current && lastSelectedRef.current !== file.id) {
      const fromIdx = selectableFiles.findIndex((f) => f.id === lastSelectedRef.current);
      const toIdx = selectableFiles.findIndex((f) => f.id === file.id);
      if (fromIdx >= 0 && toIdx >= 0) {
        const [a, b] = fromIdx < toIdx ? [fromIdx, toIdx] : [toIdx, fromIdx];
        const rangeIds = selectableFiles.slice(a, b + 1).map((f) => f.id);
        const merged = Array.from(new Set([...ids, ...rangeIds]));
        shareState.setSelectedFiles(merged);
        lastSelectedRef.current = file.id;
        if (merged.length > 0 && !shareState.selectionMode) shareState.setSelectionMode(true);
        return;
      }
    }

    const next = ids.includes(file.id)
      ? ids.filter((id) => id !== file.id)
      : [...ids, file.id];
    shareState.setSelectedFiles(next);
    lastSelectedRef.current = next.includes(file.id) ? file.id : null;

    if (next.length > 0 && !shareState.selectionMode) shareState.setSelectionMode(true);
    else if (next.length === 0 && shareState.selectionMode && ctrl) shareState.setSelectionMode(false);
  }, [shareState, selectableFiles]);

  const handleToggleSelectAll = useCallback(() => {
    if (allSelected) {
      shareState.setSelectedFiles([]);
    } else {
      shareState.setSelectedFiles(selectableFiles.map((f) => f.id));
    }
  }, [allSelected, selectableFiles, shareState]);

  const handleBulkDownload = useCallback(async () => {
    const filesToDownload = selectableFiles.filter((f) => selectedFileSet.has(f.id));
    for (let i = 0; i < filesToDownload.length; i++) {
      await operations.handleDownload(filesToDownload[i]);
      if (i < filesToDownload.length - 1) await new Promise((r) => setTimeout(r, 300));
    }
    shareState.setSelectionMode(false);
    shareState.setSelectedFiles([]);
  }, [selectableFiles, selectedFileSet, operations, shareState]);

  const handleBulkDelete = useCallback(async () => {
    if (bulkDeleting) return;
    setBulkDeleting(true);
    setBulkDeleteConfirming(false);
    let succeeded = 0;
    let failed = 0;
    for (const file of selectableFiles.filter((f) => selectedFileSet.has(f.id))) {
      try {
        await deleteShareFileMutation.mutateAsync({
          token,
          sharePassword: submittedPassword,
          fileName: file.name,
          currentSubPath: fileDir(file, shareState.currentSubPath),
        });
        succeeded++;
      } catch {
        failed++;
      }
    }
    setBulkDeleting(false);
    shareState.setSelectionMode(false);
    shareState.setSelectedFiles([]);
    if (failed === 0) shareState.addNotification('success', t('notify.deletedItems', { count: succeeded }));
    else shareState.addNotification('warning', t('notify.deletedSomeFailed', { succeeded, failed }));
  }, [bulkDeleting, deleteShareFileMutation, token, submittedPassword, selectableFiles, selectedFileSet, shareState, t]);

  const allowEditing = shareResponse?.allowEditing ?? false;

  // Keyboard shortcuts, mirroring the authenticated files view. Skips when typing
  // in an input or when an inline editor / media viewer owns the keystroke.
  useEffect(() => {
    const isTyping = (el) => {
      if (!el) return false;
      const tag = el.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
    };

    const inlineEditing = () =>
      Boolean(shareState.creatingFolder || shareState.renamingFile || shareState.deletingFile);

    const onKey = (e) => {
      if (e.defaultPrevented) return;
      if (isTyping(e.target)) return;

      // Escape — exit selection mode (defer to media viewer / inline editors)
      if (e.key === 'Escape') {
        if (shareState.viewerFile || inlineEditing()) return;
        if (shareState.selectionMode) {
          e.preventDefault();
          shareState.setSelectionMode(false);
          shareState.setSelectedFiles([]);
        }
        return;
      }

      if (shareState.viewerFile) return;

      const ctrl = e.ctrlKey || e.metaKey;
      const { altKey: alt, shiftKey: shift } = e;

      // Ctrl/Cmd+A — select all / deselect all in current folder
      if (ctrl && !alt && !shift && (e.key === 'a' || e.key === 'A')) {
        if (selectableFiles.length === 0 || inlineEditing()) return;
        e.preventDefault();
        if (!shareState.selectionMode) shareState.setSelectionMode(true);
        if (allSelected) shareState.setSelectedFiles([]);
        else shareState.setSelectedFiles(selectableFiles.map((f) => f.id));
        return;
      }

      if (inlineEditing()) return;

      // Delete — two-step bulk delete (first press confirms, second deletes)
      if (!ctrl && !alt && !shift && e.key === 'Delete') {
        if (!allowEditing) return;
        if (!shareState.selectionMode || shareState.selectedFiles.length === 0 || bulkDeleting) return;
        e.preventDefault();
        if (bulkDeleteConfirming) handleBulkDelete();
        else setBulkDeleteConfirming(true);
        return;
      }

      // F2 — rename the single selected file
      if (!ctrl && !alt && !shift && e.key === 'F2') {
        if (!allowEditing) return;
        if (shareState.selectedFiles.length !== 1) return;
        const file = selectableFiles.find((f) => f.id === shareState.selectedFiles[0]);
        if (!file) return;
        e.preventDefault();
        operations.initiateRename(file);
        return;
      }

      if (ctrl || alt || shift) return;

      // g / l — switch grid / list view
      if (e.key === 'g' || e.key === 'G') {
        e.preventDefault();
        shareState.setViewMode('grid');
        return;
      }
      if (e.key === 'l' || e.key === 'L') {
        e.preventDefault();
        shareState.setViewMode('list');
      }
    };

    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    shareState,
    operations,
    allowEditing,
    selectableFiles,
    allSelected,
    bulkDeleteConfirming,
    bulkDeleting,
    handleBulkDelete,
  ]);

  const handlePasswordSubmit = (e) => {
    e.preventDefault();
    setSubmittedPassword(password);
  };

  const handleEmailSubmit = async (e) => {
    e.preventDefault();
    try {
      await identifyMutation.mutateAsync({ token, sharePassword: submittedPassword, email });
      shareState.setCurrentSubPath('');
    } catch (err) {
      shareState.addNotification('error', err.response?.data?.error === 'Invalid email'
        ? t('sharePage.invalidEmail')
        : t('sharePage.identifyFailed'));
    }
  };

  const handleChangeEmail = async () => {
    try {
      await clearIdentityMutation.mutateAsync({ token });
      shareState.setCurrentSubPath('');
      shareState.setSelectionMode(false);
      shareState.setSelectedFiles([]);
    } catch {
      shareState.addNotification('error', t('sharePage.identifyFailed'));
    }
  };

  // Loading state
  if (loading) {
    return (
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg)' }}>
        <LoadingPanel />
      </div>
    );
  }

  // Error state
  if (shareError) {
    return (
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg)', padding: 16 }}>
        <div
          style={{
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            borderRadius: 'var(--r-lg)',
            boxShadow: 'var(--shadow-md)',
            padding: 32,
            textAlign: 'center',
            maxWidth: 420,
            width: '100%',
          }}
        >
          <div
            style={{
              width: 64, height: 64,
              background: 'var(--danger-light)',
              borderRadius: 999,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              margin: '0 auto 16px',
            }}
          >
            <FiFile color="var(--danger)" size={32} />
          </div>
          <h2 style={{ fontSize: 20, fontWeight: 600, color: 'var(--text)', marginBottom: 8 }}>{t('sharePage.notFound')}</h2>
          <p style={{ color: 'var(--text-2)', fontSize: 13 }}>{shareError.message}</p>
        </div>
      </div>
    );
  }

  // Password entry form
  if (shareResponse?.requiresPassword) {
    return (
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg)', padding: 16 }}>
        <div
          style={{
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            borderRadius: 'var(--r-lg)',
            boxShadow: 'var(--shadow-md)',
            padding: 32,
            maxWidth: 420,
            width: '100%',
          }}
        >
          <div style={{ textAlign: 'center', marginBottom: 24 }}>
            <div
              style={{
                width: 64, height: 64,
                background: 'var(--accent-light)',
                borderRadius: 999,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                margin: '0 auto 16px',
              }}
            >
              <FiLock color="var(--accent)" size={32} />
            </div>
            <h2 style={{ fontSize: 20, fontWeight: 600, color: 'var(--text)', marginBottom: 8 }}>{t('sharePage.passwordProtected')}</h2>
            <p style={{ color: 'var(--text-2)', fontSize: 13 }}>
              {shareResponse?.isDirectory ? t('sharePage.passwordBodyFolder') : t('sharePage.passwordBodyFile')}
            </p>
            {shareResponse?.fileName && (
              <p style={{ fontSize: 13, color: 'var(--text)', marginTop: 8, fontWeight: 500 }}>{shareResponse.fileName}</p>
            )}
          </div>

          <form onSubmit={handlePasswordSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div>
              <label
                htmlFor="password"
                style={{ display: 'block', fontSize: 12, fontWeight: 500, color: 'var(--text-2)', marginBottom: 6 }}
              >
                {t('share.password')}
              </label>
              <input
                type="password"
                id="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t('share.enterPassword')}
                autoFocus
                style={{
                  width: '100%',
                  padding: '10px 14px',
                  border: '1px solid var(--border)',
                  borderRadius: 'var(--r-sm)',
                  background: 'var(--surface-2)',
                  color: 'var(--text)',
                  fontSize: 13,
                  fontFamily: 'inherit',
                  outline: 'none',
                }}
              />
            </div>
            <Btn type="submit" variant="primary" size="lg" style={{ width: '100%' }}>
              {t('sharePage.unlock')}
            </Btn>
          </form>
        </div>
      </div>
    );
  }

  // Email entry form (private-uploads shares)
  if (needsEmail) {
    return (
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg)', padding: 16 }}>
        <div
          style={{
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            borderRadius: 'var(--r-lg)',
            boxShadow: 'var(--shadow-md)',
            padding: 32,
            maxWidth: 420,
            width: '100%',
          }}
        >
          <div style={{ textAlign: 'center', marginBottom: 24 }}>
            <div
              style={{
                width: 64, height: 64,
                background: 'var(--accent-light)',
                borderRadius: 999,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                margin: '0 auto 16px',
              }}
            >
              <FiMail color="var(--accent)" size={32} />
            </div>
            <h2 style={{ fontSize: 20, fontWeight: 600, color: 'var(--text)', marginBottom: 8 }}>{t('sharePage.emailTitle')}</h2>
            <p style={{ color: 'var(--text-2)', fontSize: 13 }}>{t('sharePage.emailBody')}</p>
            {shareResponse?.fileName && (
              <p style={{ fontSize: 13, color: 'var(--text)', marginTop: 8, fontWeight: 500 }}>{shareResponse.fileName}</p>
            )}
          </div>

          <form onSubmit={handleEmailSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div>
              <label
                htmlFor="email"
                style={{ display: 'block', fontSize: 12, fontWeight: 500, color: 'var(--text-2)', marginBottom: 6 }}
              >
                {t('sharePage.email')}
              </label>
              <input
                type="email"
                id="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
                autoFocus
                required
                style={{
                  width: '100%',
                  padding: '10px 14px',
                  border: '1px solid var(--border)',
                  borderRadius: 'var(--r-sm)',
                  background: 'var(--surface-2)',
                  color: 'var(--text)',
                  fontSize: 13,
                  fontFamily: 'inherit',
                  outline: 'none',
                }}
              />
            </div>
            <Btn type="submit" variant="primary" size="lg" style={{ width: '100%' }} disabled={identifyMutation.isPending || !email}>
              {identifyMutation.isPending ? <Spinner size={14} /> : t('sharePage.continue')}
            </Btn>
          </form>
        </div>
      </div>
    );
  }

  // Single file view
  if (singleFile) {
    const viewable = isViewableFile(singleFile);
    return (
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg)', padding: 16, overflow: 'auto' }}>
        <div
          style={{
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            borderRadius: 'var(--r-lg)',
            boxShadow: 'var(--shadow-md)',
            padding: 32,
            maxWidth: 480,
            width: '100%',
          }}
        >
          <div style={{ textAlign: 'center' }}>
            <h2 style={{ fontSize: 22, fontWeight: 600, color: 'var(--text)', marginBottom: 8, wordBreak: 'break-word' }}>{singleFile.name}</h2>
            <p style={{ color: 'var(--text-2)', fontSize: 13, marginBottom: 20 }}>
              {singleFile.size != null ? formatFileSize(singleFile.size) : t('sharePage.unknownSize')}
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {viewable && (
                <Btn variant="surface" size="lg" onClick={() => setSingleViewerOpen(true)} style={{ width: '100%' }}>
                  <FiEye size={16} />
                  {t('menu.view')}
                </Btn>
              )}
              <Btn
                variant="primary"
                size="lg"
                onClick={() => operations.handleDownload({ name: singleFile.name })}
                style={{ width: '100%' }}
              >
                <FiDownload size={16} />
                {t('common.download')}
              </Btn>
            </div>
          </div>
        </div>

        {viewable && singleViewerOpen && (
          <Suspense fallback={null}>
            <MediaViewer
              viewerFile={singleFile}
              viewableFiles={singleFileList}
              currentPath=""
              shareToken={token}
              sharePassword={submittedPassword}
              singleFileShare
              onClose={closeSingleViewer}
              onSelectFile={noopSelect}
            />
          </Suspense>
        )}
      </div>
    );
  }

  // Directory view
  if (shareResponse?.isDirectory) {
    const breadcrumbItems = (shareState.currentSubPath || '').split('/').filter(Boolean);

    return (
      <div
        style={{ flex: 1, display: 'flex', flexDirection: 'column', background: 'var(--bg)', minHeight: 0, position: 'relative', overflow: 'hidden' }}
        onClick={operations.closeContextMenu}
        onDragOver={operations.handleDragOver}
        onDragLeave={operations.handleDragLeave}
        onDrop={operations.handleDropEvent}
      >
        {/* Drag overlay */}
        {shareState.isDragging && shareResponse.allowEditing && (
          <div className="tc-drag-overlay">
            <div style={{ textAlign: 'center', color: 'var(--accent)' }}>
              <FiUpload size={40} style={{ marginBottom: 12 }} />
              <div style={{ fontSize: 18, fontWeight: 700 }}>{t('files.dropToUpload')}</div>
              <div style={{ fontSize: 13, opacity: 0.7, marginTop: 4 }}>
                {t('files.filesUploadedToCurrent')}
              </div>
            </div>
          </div>
        )}

        {/* Toolbar */}
        <div
          style={{
            minHeight: 52,
            padding: '8px 16px',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            borderBottom: '1px solid var(--border)',
            background: 'var(--surface)',
            flexShrink: 0,
            flexWrap: 'wrap',
          }}
        >
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 13,
              fontWeight: 600,
              color: 'var(--text)',
              maxWidth: 280,
            }}
            title={shareResponse.fileName}
          >
            <FiFolder size={14} color="var(--accent)" />
            <span className="tc-truncate" style={{ maxWidth: 220 }}>{shareResponse.fileName}</span>
          </span>
          <span style={{ fontSize: 12, color: 'var(--text-3)' }} className="tc-share-owner">
            {t('sharePage.sharedBy', { owner: shareResponse.ownerUsername })}
          </span>
          {shareResponse.privateUploads && shareResponse.uploaderEmail && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-2)' }}>
              <FiMail size={12} />
              <span className="tc-truncate" style={{ maxWidth: 200 }} title={shareResponse.uploaderEmail}>
                {t('sharePage.uploadingAs', { email: shareResponse.uploaderEmail })}
              </span>
              <Btn variant="ghost" size="sm" onClick={handleChangeEmail} disabled={clearIdentityMutation.isPending}>
                {t('sharePage.changeEmail')}
              </Btn>
            </span>
          )}

          <Divider vertical />

          {shareResponse.allowEditing && (
            <>
              <Btn variant="primary" size="sm" onClick={() => fileInputRef.current?.click()}>
                <FiUpload size={13} />
                {t('common.upload')}
              </Btn>
              <input
                ref={fileInputRef}
                type="file"
                style={{ display: 'none' }}
                multiple
                onChange={operations.handleUploadFromInput}
              />
            </>
          )}

          <Btn
            variant={shareState.selectionMode ? 'primary' : 'surface'}
            size="sm"
            onClick={() => shareState.setSelectionMode(!shareState.selectionMode)}
          >
            <FiCheckSquare size={13} />
            {shareState.selectionMode ? t('files.selecting') : t('common.select')}
          </Btn>

          {shareState.selectionMode && (
            <>
              <Divider vertical />
              <span style={{ fontSize: 12, color: 'var(--text-2)', fontWeight: 500 }}>
                {t('files.nSelected', { count: shareState.selectedFiles.length })}
              </span>
              <Btn
                variant="surface"
                size="sm"
                onClick={handleToggleSelectAll}
                disabled={selectableFiles.length === 0 || bulkDeleting}
              >
                {allSelected ? <FiSquare size={13} /> : <FiCheckSquare size={13} />}
                {allSelected ? t('files.deselectAll') : t('files.selectAll')}
              </Btn>
              <IconBtn
                icon={FiDownload}
                title={t('files.downloadSelected')}
                disabled={shareState.selectedFiles.length === 0 || bulkDeleting}
                onClick={handleBulkDownload}
              />
              {shareResponse.allowEditing && (
                <>
                  {bulkDeleteConfirming ? (
                    <>
                      <span style={{ fontSize: 12, color: 'var(--danger)', fontWeight: 600 }}>
                        {t('files.deleteN', { count: shareState.selectedFiles.length })}
                      </span>
                      <Btn variant="danger" size="sm" onClick={handleBulkDelete} disabled={bulkDeleting}>
                        {bulkDeleting ? t('files.deleting') : t('common.confirm')}
                      </Btn>
                      <Btn variant="ghost" size="sm" onClick={() => setBulkDeleteConfirming(false)} disabled={bulkDeleting}>
                        {t('common.cancel')}
                      </Btn>
                    </>
                  ) : (
                    <IconBtn
                      icon={FiTrash2}
                      title={t('files.deleteSelected')}
                      danger
                      disabled={shareState.selectedFiles.length === 0 || bulkDeleting}
                      onClick={() => setBulkDeleteConfirming(true)}
                    />
                  )}
                </>
              )}
            </>
          )}

          <div style={{ flex: 1 }} />

          <select
            value={shareState.sortBy}
            onChange={(e) => shareState.setSortBy(e.target.value)}
            style={{
              fontFamily: 'inherit',
              fontSize: 12,
              padding: '6px 10px',
              border: '1px solid var(--border)',
              background: 'var(--surface)',
              color: 'var(--text)',
              borderRadius: 'var(--r-sm)',
              cursor: 'pointer',
            }}
          >
            <option value="name-asc">{t('files.sortNameAsc')}</option>
            <option value="name-desc">{t('files.sortNameDesc')}</option>
            <option value="date-desc">{t('files.sortDateNew')}</option>
            <option value="date-asc">{t('files.sortDateOld')}</option>
            <option value="size-desc">{t('files.sortSizeBig')}</option>
            <option value="size-asc">{t('files.sortSizeSmall')}</option>
          </select>

          <Divider vertical />

          <div
            style={{
              display: 'flex',
              background: 'var(--surface-2)',
              borderRadius: 'var(--r-sm)',
              padding: 2,
              gap: 2,
            }}
          >
            <IconBtn
              icon={FiGrid}
              title={t('files.gridView')}
              onClick={() => shareState.setViewMode('grid')}
              active={shareState.viewMode === 'grid'}
              width={26}
              height={26}
              size={14}
            />
            <IconBtn
              icon={FiList}
              title={t('files.listView')}
              onClick={() => shareState.setViewMode('list')}
              active={shareState.viewMode === 'list'}
              width={26}
              height={26}
              size={14}
            />
          </div>
        </div>

        {/* Breadcrumb */}
        <div
          style={{
            padding: '0 16px',
            height: 40,
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            flexShrink: 0,
            background: 'var(--surface)',
            borderBottom: '1px solid var(--border)',
            overflow: 'hidden',
          }}
        >
          <button
            onClick={() => operations.navigateToBreadcrumb(0)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 13,
              fontWeight: breadcrumbItems.length === 0 ? 600 : 500,
              color: breadcrumbItems.length === 0 ? 'var(--text)' : 'var(--text-3)',
              background: 'transparent',
              border: 'none',
              cursor: 'pointer',
              padding: '4px 6px',
              borderRadius: 'var(--r-xs)',
              fontFamily: 'inherit',
            }}
          >
            <FiHome size={13} />
            {shareResponse.fileName}
          </button>
          {breadcrumbItems.map((folder, i) => {
            const isLast = i === breadcrumbItems.length - 1;
            return (
              <span key={`${folder}-${i}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <FiChevronRight size={13} color="var(--text-3)" />
                <button
                  onClick={() => operations.navigateToBreadcrumb(i + 1)}
                  style={{
                    fontSize: 13,
                    fontWeight: isLast ? 600 : 500,
                    color: isLast ? 'var(--text)' : 'var(--text-3)',
                    background: 'transparent',
                    border: 'none',
                    cursor: 'pointer',
                    padding: '4px 6px',
                    borderRadius: 'var(--r-xs)',
                    fontFamily: 'inherit',
                  }}
                >
                  {folder}
                </button>
              </span>
            );
          })}
        </div>

        <TypeFilter value={typeFilter} onChange={shareState.setTypeFilter} />

        {typeFilter && typeQuery.data?.truncated && (
          <div style={{ padding: '8px 16px', fontSize: 12, color: 'var(--text-2)', background: 'var(--surface-2)', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
            {t('sharePage.typeTruncated', { count: typeQuery.data.files.length })}
          </div>
        )}

        {/* Files area */}
        <div className="files-area" style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', minHeight: 0 }}>
          <div
            style={{
              flex: 1,
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              borderRadius: 'var(--r-lg)',
              boxShadow: 'var(--shadow-sm)',
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column',
              minHeight: 0,
            }}
          >
            {listing.isPending ? (
              <LoadingPanel label={t('common.loading')} />
            ) : listing.isError ? (
              <EmptyState label={t('sharePage.loadFailed')} />
            ) : (shareState.sortedFilteredFiles || []).length === 0 ? (
              <EmptyState
                label={
                  typeFilter ? t('sharePage.noFilesOfType')
                  : shareResponse.privateUploads && !shareState.currentSubPath ? t('sharePage.noUploadsYet')
                  : t('sharePage.thisFolderEmpty')
                }
              />
            ) : (
              <Suspense fallback={<LoadingPanel />}>
                <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
                  {shareState.viewMode === 'list' && (
                    <div
                      style={{
                        flexShrink: 0,
                        background: 'var(--surface-2)',
                        borderBottom: '1px solid var(--border)',
                      }}
                      className="tc-share-list-header"
                    >
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: '1fr 150px 150px 200px',
                          gap: 16,
                          padding: '10px 24px',
                        }}
                      >
                        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-3)', letterSpacing: '.05em', textTransform: 'uppercase' }}>{t('common.name')}</div>
                        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-3)', letterSpacing: '.05em', textTransform: 'uppercase' }}>{t('common.size')}</div>
                        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-3)', letterSpacing: '.05em', textTransform: 'uppercase' }}>{t('common.modified')}</div>
                        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-3)', letterSpacing: '.05em', textTransform: 'uppercase', textAlign: 'right' }}>{t('common.actions')}</div>
                      </div>
                    </div>
                  )}
                  {shareState.viewMode === 'grid' ? (
                    <ShareGrid
                      key={typeFilter}
                      files={shareState.sortedFilteredFiles || []}
                      token={token}
                      submittedPassword={submittedPassword}
                      currentSubPath={shareState.currentSubPath}
                      allowEditing={shareResponse.allowEditing}
                      deletingFile={shareState.deletingFile}
                      renamingFile={shareState.renamingFile}
                      newFileName={shareState.newFileName}
                      onNewFileNameChange={shareState.setNewFileName}
                      onCancelRename={operations.cancelRename}
                      onConfirmRename={() => operations.confirmRename(shareState.renamingFile, shareState.newFileName)}
                      onCancelDelete={operations.cancelDelete}
                      onConfirmDelete={() => operations.confirmDelete(shareState.deletingFile)}
                      processingFile={shareState.processingFile}
                      onFileClick={(file) => {
                        if (file.isDirectory) {
                          operations.navigateToSubFolder(file.name);
                        } else if (isViewableFile(file)) {
                          operations.openMediaViewer(file);
                        }
                      }}
                      onContextMenu={operations.handleContextMenu}
                      onDownload={operations.handleDownload}
                      onInitiateRename={operations.initiateRename}
                      onInitiateDelete={operations.initiateDelete}
                      onOpenMediaViewer={operations.openMediaViewer}
                      onOpenLocation={typeFilter ? operations.openFileLocation : undefined}
                      formatFileSize={operations.formatFileSize}
                      selectionMode={shareState.selectionMode}
                      selectedFiles={selectedFileSet}
                      onToggleSelect={toggleSelection}
                    />
                  ) : (
                    <ShareList
                      key={typeFilter}
                      files={shareState.sortedFilteredFiles || []}
                      allowEditing={shareResponse.allowEditing}
                      deletingFile={shareState.deletingFile}
                      renamingFile={shareState.renamingFile}
                      newFileName={shareState.newFileName}
                      setNewFileName={shareState.setNewFileName}
                      cancelDelete={operations.cancelDelete}
                      confirmDelete={() => operations.confirmDelete(shareState.deletingFile)}
                      cancelRename={operations.cancelRename}
                      confirmRename={() => operations.confirmRename(shareState.renamingFile, shareState.newFileName)}
                      processingFile={shareState.processingFile}
                      onFileClick={(file) => {
                        if (file.isDirectory) {
                          operations.navigateToSubFolder(file.name);
                        } else if (isViewableFile(file)) {
                          operations.openMediaViewer(file);
                        }
                      }}
                      onDownload={operations.handleDownload}
                      onContextMenu={operations.handleContextMenu}
                      onInitiateRename={operations.initiateRename}
                      onInitiateDelete={operations.initiateDelete}
                      onOpenMediaViewer={operations.openMediaViewer}
                      onOpenLocation={typeFilter ? operations.openFileLocation : undefined}
                      formatFileSize={operations.formatFileSize}
                      selectionMode={shareState.selectionMode}
                      selectedFiles={selectedFileSet}
                      onToggleSelect={toggleSelection}
                    />
                  )}
                </div>
              </Suspense>
            )}
          </div>
        </div>

        {/* Media Viewer Modal */}
        {shareState.viewerFile && (
          <Suspense fallback={null}>
            <MediaViewer
              viewerFile={shareState.viewerFile}
              viewableFiles={shareState.viewableFiles}
              currentPath={shareState.currentSubPath}
              shareToken={token}
              sharePassword={submittedPassword}
              onClose={operations.closeMediaViewer}
              onNavigate={operations.navigateViewer}
              onSelectFile={operations.selectViewerFile}
            />
          </Suspense>
        )}

        {/* Context Menu */}
        {shareState.contextMenu && (
          <Suspense fallback={null}>
            <ContextMenu
              contextMenu={shareState.contextMenu}
              file={shareState.selectedContextFile}
              onClose={operations.closeContextMenu}
              onNavigateToFolder={() => {
                if (shareState.selectedContextFile?.isDirectory) {
                  operations.navigateToSubFolder(shareState.selectedContextFile.name);
                }
                operations.closeContextMenu();
              }}
              onDownload={() => {
                if (shareState.selectedContextFile) {
                  operations.handleDownload(shareState.selectedContextFile);
                }
                operations.closeContextMenu();
              }}
              onView={() => {
                if (shareState.selectedContextFile) {
                  operations.openMediaViewer(shareState.selectedContextFile);
                }
                operations.closeContextMenu();
              }}
              onOpenLocation={
                typeFilter
                  ? () => {
                      if (shareState.selectedContextFile) {
                        operations.openFileLocation(shareState.selectedContextFile);
                      }
                      operations.closeContextMenu();
                    }
                  : undefined
              }
              onRename={
                shareResponse.allowEditing
                  ? () => {
                      if (shareState.selectedContextFile) {
                        operations.initiateRename(shareState.selectedContextFile);
                      }
                      operations.closeContextMenu();
                    }
                  : undefined
              }
              onDelete={
                shareResponse.allowEditing
                  ? () => {
                      if (shareState.selectedContextFile) {
                        operations.initiateDelete(shareState.selectedContextFile);
                      }
                      operations.closeContextMenu();
                    }
                  : undefined
              }
            />
          </Suspense>
        )}

        {/* Upload Progress */}
        {shareState.uploadingFiles.length > 0 && (
          <div
            style={{
              position: 'absolute',
              bottom: 24,
              right: 24,
              background: 'var(--surface)',
              borderRadius: 'var(--r-md)',
              boxShadow: 'var(--shadow-lg)',
              padding: 20,
              width: 320,
              border: '1px solid var(--border)',
              zIndex: 40,
            }}
          >
            <h3 style={{ fontWeight: 600, marginBottom: 12, color: 'var(--text)', fontSize: 14 }}>
              {t('sharePage.uploadingN', { count: shareState.uploadingFiles.length })}
            </h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 192, overflow: 'auto' }}>
              {shareState.uploadingFiles.map((file) => (
                <div key={file.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                  {file.status === 'uploading' && <Spinner size={14} color="var(--accent)" borderColor="var(--border)" thickness={2} />}
                  {file.status === 'success' && <span style={{ color: 'var(--success)' }}>✓</span>}
                  {file.status === 'error' && <span style={{ color: 'var(--danger)' }}>✗</span>}
                  <span className="tc-truncate" style={{ color: 'var(--text-2)' }}>{file.fileName}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        <style jsx>{`
          .tc-share-owner { display: none; }
          @media (min-width: 640px) {
            .tc-share-owner { display: inline; }
          }
        `}</style>
      </div>
    );
  }

  return null;
}
