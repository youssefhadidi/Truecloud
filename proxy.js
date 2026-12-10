/** @format */

import { getToken } from 'next-auth/jwt';
import { NextResponse } from 'next/server';
import {
  APP_CHOICE_COOKIE,
  APP_CHOICE_PARAM,
  appChoiceCookieOptions,
  isAppChoice,
} from '@/lib/appChoice';

/**
 * New-vs-legacy app choice. Runs before anything else so a user who picked the
 * legacy app never gets a page from this one. Returns a response to send, or
 * null to continue with the normal routing.
 */
function handleAppChoice(request) {
  const legacyUrl = process.env.LEGACY_APP_URL;
  const requested = request.nextUrl.searchParams.get(APP_CHOICE_PARAM);

  // ?app=new / ?app=legacy: remember the choice, then go where it points.
  if (isAppChoice(requested) && (requested === 'new' || legacyUrl)) {
    let target;
    if (requested === 'legacy') {
      target = new URL(legacyUrl);
    } else {
      target = request.nextUrl.clone();
      target.searchParams.delete(APP_CHOICE_PARAM);
    }
    const response = NextResponse.redirect(target);
    response.cookies.set(APP_CHOICE_COOKIE, requested, appChoiceCookieOptions(request));
    return response;
  }

  if (legacyUrl && request.cookies.get(APP_CHOICE_COOKIE)?.value === 'legacy') {
    return NextResponse.redirect(new URL(legacyUrl));
  }

  return null;
}

export async function proxy(request) {
  const { pathname } = request.nextUrl;

  const appChoiceResponse = handleAppChoice(request);
  if (appChoiceResponse) return appChoiceResponse;

  // Add version header to force cache invalidation on deployments
  const buildId = process.env.NEXT_BUILD_ID || new Date().getTime().toString();

  const token = await getToken({ req: request, secret: process.env.NEXTAUTH_SECRET });
  const isAuthenticated = !!token;

  // Root: redirect based on auth status
  if (pathname === '/') {
    return NextResponse.redirect(
      new URL(isAuthenticated ? '/files/list' : '/auth/login', request.url)
    );
  }

  // Auth routes (/auth/*): allow through — never redirect to login from here
  if (pathname.startsWith('/auth/')) {
    // If already authenticated, bounce away from login page
    if (isAuthenticated) {
      return NextResponse.redirect(new URL('/files/list', request.url));
    }
    return NextResponse.next();
  }

  // Protected routes: redirect to login if not authenticated
  if (!isAuthenticated) {
    return NextResponse.redirect(new URL('/auth/login', request.url));
  }

  const response = NextResponse.next();
  response.headers.set('X-App-Version', buildId);
  return response;
}

export const config = {
  matcher: [
    /*
     * Match all paths except:
     * - api routes
     * - _next/static, _next/image (Next.js internals)
     * - favicon.ico
     * - s/ (public share routes - no auth required)
     * - vendor/ (static decoder libs the 3D viewer loads on share pages too)
     */
    '/((?!api|_next/static|_next/image|favicon.ico|s/|vendor/).*)',
  ],
};
