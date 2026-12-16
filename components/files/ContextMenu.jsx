/** @format */

'use client';

import { useEffect, useRef } from 'react';
import {
  FiFolder, FiEdit, FiDownload, FiVideo, FiImage, FiTrash2, FiBox, FiShare2,
  FiRotateCcw, FiStar, FiMusic, FiFileText, FiHeart,
} from 'react-icons/fi';
import { isImage, isVideo, isAudio, isPdf, isXlsx, is3dFile } from '@/lib/clientFileUtils';
import { useTranslation } from '@/components/LanguageProvider';

const isInTrash = (path) => path === 'trash' || path.startsWith('trash/') || path.startsWith('trash\\');

function MenuItem({ icon: Icon, label, onClick, danger, accent }) {
  const color = danger ? 'var(--danger)' : accent ? 'var(--accent)' : 'var(--text)';
  return (
    <button
      onClick={onClick}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        width: '100%',
        padding: '8px 10px',
        fontSize: 13,
        fontWeight: 500,
        borderRadius: 'var(--r-xs)',
        border: 'none',
        cursor: 'pointer',
        background: 'transparent',
        color,
        transition: 'background 120ms',
        fontFamily: 'inherit',
        textAlign: 'left',
      }}
      onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--surface-2)')}
      onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
    >
      {Icon && <Icon size={14} color={danger ? 'var(--danger)' : 'var(--text-2)'} />}
      <span style={{ flex: 1 }}>{label}</span>
    </button>
  );
}

function MenuDivider() {
  return <div style={{ height: 1, background: 'var(--border)', margin: '4px 0' }} />;
}

export default function ContextMenu({
  contextMenu,
  file,
  currentPath = '',
  onNavigateToFolder,
  onOpenLocation,
  onRename,
  onDownload,
  onView,
  onDelete,
  onRestore,
  onShare,
  onToggleFavorite,
  isFavorite = false,
  onToggleLike,
  isLiked = false,
  onClose,
}) {
  const ref = useRef(null);
  const { t } = useTranslation();

  useEffect(() => {
    if (!contextMenu) return undefined;
    function handler(e) {
      if (ref.current && !ref.current.contains(e.target)) onClose?.();
    }
    function escHandler(e) {
      if (e.key === 'Escape') onClose?.();
    }
    const timer = setTimeout(() => {
      document.addEventListener('mousedown', handler);
      document.addEventListener('keydown', escHandler);
    }, 0);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('mousedown', handler);
      document.removeEventListener('keydown', escHandler);
    };
  }, [contextMenu, onClose]);

  if (!contextMenu || !file) return null;

  const inTrash = isInTrash(currentPath);
  const adjX = Math.min(contextMenu.x, (typeof window !== 'undefined' ? window.innerWidth : 1200) - 220);
  const adjY = Math.min(contextMenu.y, (typeof window !== 'undefined' ? window.innerHeight : 800) - 320);

  let viewIcon = null;
  if (file && !file.isDirectory) {
    if (is3dFile(file.name)) viewIcon = FiBox;
    else if (isVideo(file.name)) viewIcon = FiVideo;
    else if (isImage(file.name)) viewIcon = FiImage;
    else if (isAudio(file.name)) viewIcon = FiMusic;
    else if (isPdf(file.name) || isXlsx(file.name)) viewIcon = FiFileText;
  }

  return (
    <div
      ref={ref}
      className="tc-anim-scale"
      style={{
        position: 'fixed',
        left: adjX,
        top: adjY,
        zIndex: 9000,
        background: 'var(--surface)',
        border: '1px solid var(--border)',
        borderRadius: 'var(--r-md)',
        boxShadow: 'var(--shadow-xl)',
        padding: 4,
        minWidth: 200,
      }}
      onClick={(e) => e.stopPropagation()}
    >
      {file.isDirectory ? (
        <>
          <MenuItem icon={FiFolder} label={t('menu.openFolder')} onClick={onNavigateToFolder} />
          {!inTrash && (
            <>
              {onRename && <MenuItem icon={FiEdit} label={t('common.rename')} onClick={onRename} />}
              {onDownload && <MenuItem icon={FiDownload} label={t('menu.downloadAsZip')} onClick={onDownload} />}
            </>
          )}
        </>
      ) : (
        <>
          {onDownload && <MenuItem icon={FiDownload} label={t('common.download')} onClick={onDownload} />}
          {!inTrash && onRename && <MenuItem icon={FiEdit} label={t('common.rename')} onClick={onRename} />}
          {viewIcon && onView && <MenuItem icon={viewIcon} label={t('menu.view')} onClick={onView} accent />}
          {onOpenLocation && <MenuItem icon={FiFolder} label={t('likedPage.openFolder')} onClick={onOpenLocation} />}
        </>
      )}

      {!inTrash && (
        <>
          {/* The two collections are disjoint: folders are bookmarked as sidebar
              favorites, files are liked into the gallery at /files/liked. */}
          {file.isDirectory
            ? onToggleFavorite && (
                <MenuItem
                  icon={FiStar}
                  label={isFavorite ? t('menu.removeFromFavorites') : t('menu.addToFavorites')}
                  onClick={onToggleFavorite}
                />
              )
            : onToggleLike && (
                <MenuItem
                  icon={FiHeart}
                  label={isLiked ? t('menu.unlike') : t('menu.like')}
                  onClick={onToggleLike}
                  accent={isLiked}
                />
              )}
          {onShare && <MenuItem icon={FiShare2} label={t('common.share')} onClick={onShare} />}
        </>
      )}

      {(inTrash || onDelete) && (
        <>
          <MenuDivider />
          {inTrash ? (
            <>
              <MenuItem icon={FiRotateCcw} label={t('menu.restore')} onClick={onRestore} accent />
              <MenuItem icon={FiTrash2} label={t('menu.deletePermanently')} onClick={onDelete} danger />
            </>
          ) : (
            <MenuItem icon={FiTrash2} label={t('common.delete')} onClick={onDelete} danger />
          )}
        </>
      )}
    </div>
  );
}
