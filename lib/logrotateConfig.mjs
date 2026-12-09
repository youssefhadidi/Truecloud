/** @format */

/**
 * Installs the repo's truecloud.logrotate as /etc/logrotate.d/truecloud.
 *
 * WHY AT STARTUP:
 * The service appends to /var/log/truecloud/*.log forever. Rotation needs a
 * file in /etc/logrotate.d, and copying it by hand on every instance is a step
 * that gets forgotten. The service runs as root, so it puts the file in place
 * itself — and because it compares on every start, a change to the repo copy
 * reaches every instance with its next update.
 *
 * Leaves alone a file someone wrote or edited by hand: only one carrying the
 * managed marker (or the header of the first, unmarked version, which may have
 * been copied by hand) is replaced. Best-effort throughout: a failure here
 * only means logs are not rotated, never that the server does not start.
 */

import { readFile, writeFile, rename, unlink, access } from 'node:fs/promises';
import { resolve } from 'node:path';

const SOURCE = resolve(process.cwd(), 'truecloud.logrotate');
const TARGET_DIR = '/etc/logrotate.d';
const TARGET = `${TARGET_DIR}/truecloud`;
// Outside /etc/logrotate.d: logrotate reads every file in that directory, so a
// temp file left there by a crash would be loaded as a duplicate config.
const TEMP = '/etc/.truecloud-logrotate.tmp';

const MANAGED_MARKER = '# Managed by Truecloud';
const FIRST_VERSION_HEADER = '# Rotation for the logs truecloud.service appends to.';

function isOurs(content) {
  return content.includes(MANAGED_MARKER) || content.startsWith(FIRST_VERSION_HEADER);
}

export async function ensureLogrotateConfig() {
  if (process.platform !== 'linux') return;

  try {
    await access(TARGET_DIR);
  } catch {
    console.warn(
      '[logrotate] /etc/logrotate.d not found — is logrotate installed? Logs in /var/log/truecloud will grow unbounded. Install it from Admin → System Health.',
    );
    return;
  }

  try {
    const desired = await readFile(SOURCE, 'utf8');
    const current = await readFile(TARGET, 'utf8').catch(() => null);
    if (current === desired) return;
    if (current !== null && !isOurs(current)) {
      console.log('[logrotate] /etc/logrotate.d/truecloud is managed by hand; leaving it as it is');
      return;
    }
    // 0644: logrotate skips config files that are group- or world-writable.
    await writeFile(TEMP, desired, { mode: 0o644 });
    await rename(TEMP, TARGET);
    console.log(`[logrotate] ${current === null ? 'installed' : 'updated'} /etc/logrotate.d/truecloud`);
  } catch (err) {
    await unlink(TEMP).catch(() => {});
    console.warn('[logrotate] could not install /etc/logrotate.d/truecloud:', err?.message || err);
  }
}
