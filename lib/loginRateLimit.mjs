/** @format */

// Brute-force protection for the login form, per client IP.
//
// Deliberately not per account: that would let anyone lock a user out by
// typing wrong passwords for their email. The IP comes from
// clientIpFromHeaders (see shareRateLimit.mjs for the proxy requirements).

import { isIPv6 } from 'node:net';

const WINDOW_MS = 10 * 60 * 1000; // failures are counted within a 10-min window
const MAX_FAILURES = 10; // failures per client before it is locked
const LOCKOUT_MS = 15 * 60 * 1000; // how long a lock lasts
const SWEEP_AT = 5000;

// client -> { count, windowStart, lockedUntil }. On globalThis because Next may
// load this module into more than one bundle.
const clients = (globalThis.__loginAttempts ??= new Map());

const isStale = (rec, now) =>
  rec.lockedUntil ? rec.lockedUntil <= now : now - rec.windowStart > WINDOW_MS;

/** An IPv6 client controls its whole /64, so that is what gets limited. */
export function clientKey(ip) {
  if (!ip) return 'unknown';
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1];
  if (!isIPv6(ip)) return ip;
  const [head, tail] = ip.toLowerCase().split('%')[0].split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined
    ? left
    : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}

/**
 * Register a login attempt. It counts as a failure from the start, so parallel
 * guesses can't all slip in before the first one is recorded; call succeed()
 * to take it back. Earlier failures stay counted, otherwise someone with an
 * account could reset the limit by signing in between guesses.
 * @param {string|null} ip
 * @returns {{ limited: boolean, succeed: () => void }}
 */
export function beginLoginAttempt(ip) {
  const now = Date.now();
  const key = clientKey(ip);
  let rec = clients.get(key);
  if (rec && !isStale(rec, now) && rec.lockedUntil) return { limited: true, succeed() {} };

  if (!rec || isStale(rec, now)) {
    if (clients.size > SWEEP_AT) {
      for (const [k, r] of clients) if (isStale(r, now)) clients.delete(k);
    }
    rec = { count: 0, windowStart: now, lockedUntil: 0 };
    clients.set(key, rec);
  }
  rec.count += 1;
  if (rec.count >= MAX_FAILURES) rec.lockedUntil = now + LOCKOUT_MS;

  return {
    limited: false,
    succeed() {
      rec.count -= 1;
      if (rec.count < MAX_FAILURES) rec.lockedUntil = 0;
    },
  };
}
