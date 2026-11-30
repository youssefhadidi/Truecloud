/** @format */

import { NextResponse } from 'next/server';
import { requireAuth, requireAuthNoActivity } from '@/lib/authCheck';
import { prisma } from '@/lib/prisma';

const MAX_PATH_LENGTH = 1024;

/**
 * GET /api/account/download-destination
 * Returns the destination folder last picked on the downloads page. Read-only,
 * so it does not reset the session-lock inactivity timer.
 */
export async function GET() {
  const { session, error } = await requireAuthNoActivity();
  if (error) return error;

  try {
    const user = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { downloadDestination: true },
    });
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }
    return NextResponse.json({ path: user.downloadDestination ?? '' });
  } catch (err) {
    console.error('Error fetching download destination:', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

/**
 * PUT /api/account/download-destination  { path: string }
 * Stores the destination as a preference only. The folder may not exist yet
 * (the field accepts typed paths), and the download route itself validates and
 * resolves the path when a download is started, so nothing is checked on disk here.
 */
export async function PUT(req) {
  const { session, error } = await requireAuth();
  if (error) return error;

  try {
    const { path } = await req.json();
    if (typeof path !== 'string' || path.length > MAX_PATH_LENGTH || path.includes('\0')) {
      return NextResponse.json({ error: 'Invalid path' }, { status: 400 });
    }

    await prisma.user.update({
      where: { id: session.user.id },
      data: { downloadDestination: path },
    });

    return NextResponse.json({ path });
  } catch (err) {
    console.error('Error saving download destination:', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
