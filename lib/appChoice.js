/** @format */

// Which app the user wants to use in this browser: this one ("new") or the
// legacy webgui. The cookie is shared with the legacy app (same parent domain
// via APP_CHOICE_COOKIE_DOMAIN), and each app redirects away from itself when
// it names the other one. Keep the name and values in sync with the legacy
// app's inline gate in webgui/site/index.html.
export const APP_CHOICE_COOKIE = 'truecloud-app';

export const APP_CHOICES = ['new', 'legacy'];

// Query param that sets the choice: ?app=new or ?app=legacy.
export const APP_CHOICE_PARAM = 'app';

// One year, in seconds.
export const APP_CHOICE_MAX_AGE = 60 * 60 * 24 * 365;

export function isAppChoice(value) {
  return typeof value === 'string' && APP_CHOICES.includes(value);
}

/**
 * Cookie options for NextResponse.cookies.set. Not httpOnly: the legacy app
 * reads it from document.cookie. Domain is omitted when the env var is unset,
 * which scopes the cookie to the current host (localhost in dev).
 */
export function appChoiceCookieOptions(request) {
  const forwardedProto = request.headers.get('x-forwarded-proto');
  const secure = (forwardedProto || request.nextUrl.protocol.replace(':', '')) === 'https';
  const domain = process.env.APP_CHOICE_COOKIE_DOMAIN || undefined;
  return {
    path: '/',
    maxAge: APP_CHOICE_MAX_AGE,
    sameSite: 'lax',
    secure,
    ...(domain ? { domain } : {}),
  };
}
