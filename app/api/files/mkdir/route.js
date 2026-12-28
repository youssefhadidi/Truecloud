/** @format */

import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/authCheck';
import { mkdir } from 'fs/promises';
import { join, resolve, sep } from 'node:path';
import { logger } from '@/lib/logger';
import { hasRootAccess, checkPathAccess, isTraversalFree } from '@/lib/pathPermissions';
import { broadcastFileChange } from '@/lib/fileChangeBroadcast';
import { requireFolderUnlock } from '@/lib/folderLocks';
import { isCachePath, CACHE_PATH_ERROR } from '@/lib/cachePaths.mjs';

const UPLOAD_DIR = process.env.UPLOAD_DIR || './uploads';
const RESOLVED_UPLOAD_DIR = resolve(process.cwd(), UPLOAD_DIR) + sep;

export async function POST(req) {
  const startTime = Date.now();
  let folderName = 'unknown';
  try {
    logger.info('POST /api/files/mkdir - Create folder request');
    const { session, error } = await requireAuth();
    if (error) return error;

    const { name, path: relativePath } = await req.json();
    folderName = name;

    if (!name) {
      logger.warn('POST /api/files/mkdir - Missing folder name');
      return NextResponse.json({ error: 'Folder name required' }, { status: 400 });
    }
    if (!isTraversalFree(name)) {
      return NextResponse.json({ error: 'Invalid folder name' }, { status: 400 });
    }

    // Check user permissions
    let pathToUse = relativePath || '';
    const isRoot = await hasRootAccess(session.user.id);
    const accessCheck = checkPathAccess({
      userId: session.user.id,
      path: pathToUse,
      operation: 'write',
      isRootUser: isRoot,
    });

    logger.debug('POST /api/files/mkdir - Access check result', {
      userId: session.user.id,
      requestedPath: pathToUse,
      isRoot,
      accessCheck,
    });

    if (!accessCheck.allowed) {
      logger.warn('POST /api/files/mkdir - Access denied', {
        requestedPath: pathToUse,
        userId: session.user.id,
        reason: accessCheck.error,
      });
      return NextResponse.json({ error: accessCheck.error }, { status: accessCheck.status });
    }

    // Use normalized path
    const adjustedPath = accessCheck.normalizedPath;
    if (accessCheck.redirected) {
      logger.info('POST /api/files/mkdir - Redirected to personal folder', {
        userId: session.user.id,
        newPath: adjustedPath,
      });
    }

    const locked = await requireFolderUnlock(req, adjustedPath);
    if (locked) return locked;

    logger.debug('POST /api/files/mkdir - Creating folder', {
      folderName,
      path: adjustedPath,
      user: session.user.email,
    });

    const targetPath = join(UPLOAD_DIR, adjustedPath, name);

    // Security: prevent directory traversal
    if (!(resolve(targetPath) + sep).startsWith(RESOLVED_UPLOAD_DIR)) {
      logger.error('POST /api/files/mkdir - Directory traversal attempt', {
        folderName,
        targetPath,
        user: session.user.email,
      });
      return NextResponse.json({ error: 'Invalid path' }, { status: 400 });
    }

    // Don't let a user create (or silently adopt, via recursive:true) a folder
    // inside a cache dir configured under UPLOAD_DIR
    if (isCachePath(targetPath)) {
      logger.warn('POST /api/files/mkdir - Blocked create inside reserved cache path', {
        folderName,
        path: adjustedPath,
        user: session.user.email,
      });
      return NextResponse.json({ error: CACHE_PATH_ERROR }, { status: 403 });
    }

    await mkdir(targetPath, { recursive: true });

    // Broadcast file change to all connected clients
    broadcastFileChange('create', adjustedPath, name, session.user.id);

    const duration = Date.now() - startTime;
    logger.info('POST /api/files/mkdir - Folder created successfully', {
      folderName,
      path: relativePath,
      duration: `${duration}ms`,
    });

    return NextResponse.json({
      success: true,
      folder: {
        name: name,
        path: targetPath,
      },
    });
  } catch (error) {
    const duration = Date.now() - startTime;
    logger.error('POST /api/files/mkdir - Error creating folder', error);
    logger.error('POST /api/files/mkdir - Error details', {
      folderName,
      duration: `${duration}ms`,
    });
    return NextResponse.json({ error: 'Failed to create folder' }, { status: 500 });
  }
}
