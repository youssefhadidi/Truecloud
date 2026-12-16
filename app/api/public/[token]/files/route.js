/** @format */

import { NextResponse } from 'next/server';
import {
  verifyShare, validateSharePath, clientIpFromHeaders,
  readShareEmail, authorizePrivatePath, privateAccessErrorBody, isShareRoot, getOwnedNames, isWithinShare, shareInnerPath,
} from '@/lib/shareAuth';
import { readdir, stat, lstat } from 'fs/promises';
import { join } from 'node:path';
import { isUploadTempName } from '@/lib/uploadTemp';
import { isCachePath, CACHE_PATH_ERROR } from '@/lib/cachePaths.mjs';
import { isShareType } from '@/lib/shareTypes.mjs';
import { listShareFilesByType } from '@/lib/shareTypeListing.mjs';

const UPLOAD_DIR = process.env.UPLOAD_DIR || './uploads';

// GET - List files in a shared directory. With ?type= (see lib/shareTypes.mjs),
// list the files of that type in the directory and all its subfolders instead.
export async function GET(req, { params }) {
  try {
    const { token } = await params;
    const password = req.headers.get('x-share-password');

    // Verify share
    const verification = await verifyShare(token, password, clientIpFromHeaders(req));

    if (!verification.valid) {
      if (verification.rateLimited) {
        return NextResponse.json(
          { error: verification.error },
          { status: 429, headers: { 'Retry-After': String(verification.retryAfter || 60) } }
        );
      }
      if (verification.requiresPassword) {
        return NextResponse.json({ error: 'Password required' }, { status: 401 });
      }
      return NextResponse.json({ error: verification.error }, { status: 404 });
    }

    const share = verification.share;

    // Only directory shares can list files
    if (!share.isDirectory) {
      return NextResponse.json({ error: 'Not a directory share' }, { status: 400 });
    }

    // Get optional subPath for navigating within the shared directory
    const url = new URL(req.url);
    const subPath = url.searchParams.get('path') || '';
    const type = url.searchParams.get('type');
    if (type && !isShareType(type)) {
      return NextResponse.json({ error: 'Invalid type' }, { status: 400 });
    }

    // Validate the path is within share scope
    const pathCheck = validateSharePath(share, subPath);
    if (!pathCheck.allowed) {
      return NextResponse.json({ error: pathCheck.error }, { status: 400 });
    }

    // Private-uploads shares: visitors only see what they uploaded
    const email = readShareEmail(req, token);
    const privateCheck = await authorizePrivatePath(share, email, subPath, { allowRoot: true });
    if (!privateCheck.allowed) {
      return NextResponse.json(privateAccessErrorBody(privateCheck), { status: privateCheck.status });
    }

    const targetDir = join(UPLOAD_DIR, pathCheck.fullPath);

    // Security: prevent directory traversal (including via symlinks)
    if (!(await isWithinShare(share, pathCheck.fullPath))) {
      return NextResponse.json({ error: 'Invalid path' }, { status: 400 });
    }

    // A cache dir configured under UPLOAD_DIR is never share-browsable
    if (isCachePath(targetDir)) {
      return NextResponse.json({ error: CACHE_PATH_ERROR }, { status: 403 });
    }

    if (type) {
      // At the root of a private-uploads share, only search this visitor's entries
      const topNames = share.privateUploads && isShareRoot(subPath) ? await getOwnedNames(share.id, email) : null;
      try {
        const { files, truncated } = await listShareFilesByType(
          targetDir, shareInnerPath(share, pathCheck.fullPath), type, { topNames, signal: req.signal },
        );
        return NextResponse.json({ files, truncated, currentPath: subPath, shareName: share.fileName });
      } catch (err) {
        // The visitor moved on to another filter or closed the page
        if (req.signal?.aborted) return new NextResponse(null, { status: 499 });
        if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') {
          return NextResponse.json({ error: 'Directory not found' }, { status: 404 });
        }
        throw err;
      }
    }

    // Read files from filesystem
    let fileNames;
    try {
      fileNames = await readdir(targetDir);
    } catch (e) {
      return NextResponse.json({ error: 'Directory not found' }, { status: 404 });
    }

    // Hide in-flight upload temp files so the share list never shows a
    // half-written upload.
    fileNames = fileNames.filter((name) => !isUploadTempName(name));

    // Hide cache dirs that sit inside the shared folder
    fileNames = fileNames.filter((name) => !isCachePath(join(targetDir, name)));

    // At the root of a private-uploads share, only list this visitor's entries
    if (share.privateUploads && isShareRoot(subPath)) {
      const owned = await getOwnedNames(share.id, email);
      fileNames = fileNames.filter((name) => owned.has(name));
    }

    // Get file stats for each file. Symlinks leading outside the share are
    // left out (every other route refuses them), as are broken ones.
    const entries = await Promise.all(
      fileNames.map(async (name) => {
        const filePath = join(targetDir, name);
        let stats;
        try {
          stats = await lstat(filePath);
          if (stats.isSymbolicLink()) {
            if (!(await isWithinShare(share, `${pathCheck.fullPath}/${name}`))) return null;
            stats = await stat(filePath);
          }
        } catch {
          return null;
        }

        return {
          id: name,
          name: name,
          size: stats.size,
          isDirectory: stats.isDirectory(),
          createdAt: stats.birthtime,
          updatedAt: stats.mtime,
        };
      })
    );
    const files = entries.filter(Boolean);

    // Note: Sorting is handled on the frontend (useSharePage.js) based on user preference
    // This avoids redundant CPU usage and allows dynamic sorting without additional API calls

    return NextResponse.json({
      files,
      currentPath: subPath,
      shareName: share.fileName,
    });
  } catch (error) {
    console.error('GET /api/public/[token]/files - Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
