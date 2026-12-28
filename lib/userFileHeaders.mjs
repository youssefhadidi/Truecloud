/** @format */

// Response headers for bytes that came from a user (or an anonymous share
// visitor) and are served from the app's own origin.
//
// An uploaded .html or .svg opened as a page would run its scripts as Truecloud,
// with the session of whoever opened it. So only types a browser cannot run
// script from are displayable; everything else is sent as a download, and
// sandboxed in case something displays it anyway. Neither header affects
// <img>, <video> or fetch(), which is how the viewers load files.

const DISPLAYABLE = /^(?:(?:image|video|audio|font)\/[^+]+|text\/plain|application\/pdf)$/;

const SANDBOX_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

/**
 * Content-Type and the headers that keep a user file from running as a page.
 * Send them on 304s too, so a browser's cached copy picks them up.
 * @param {string} mimeType
 * @param {string} fileName - name offered when the file is saved
 * @param {{ disposition?: 'inline'|'attachment' }} [options] - always set a
 *   Content-Disposition; 'inline' still becomes 'attachment' for unsafe types
 * @returns {Record<string, string>}
 */
export function userFileHeaders(mimeType, fileName, { disposition } = {}) {
  const displayable = DISPLAYABLE.test(mimeType);
  const finalDisposition = displayable ? disposition : 'attachment';
  const headers = { 'Content-Type': mimeType, 'X-Content-Type-Options': 'nosniff' };
  if (finalDisposition) {
    const name = encodeURIComponent(fileName);
    headers['Content-Disposition'] = `${finalDisposition}; filename="${name}"; filename*=UTF-8''${name}`;
  }
  if (!displayable) headers['Content-Security-Policy'] = SANDBOX_CSP;
  return headers;
}
