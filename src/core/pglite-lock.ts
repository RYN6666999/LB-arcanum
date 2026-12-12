/**
 * PGLite File Lock — prevents concurrent process access to the same data directory.
 *
 * PGLite uses embedded Postgres (WASM) which only supports one connection at a time.
 * When `gbrain embed` (which can take minutes) is running and another process tries
 * to connect, PGLite throws `Aborted()` because it can't handle concurrent access.
 *
 * This module implements a simple advisory lock using a lock file next to the data
 * directory. It uses atomic `mkdir` (which is POSIX-atomic) combined with PID tracking
 * for stale lock detection.
 *
 * Usage:
 *   const lock = await acquireLock(dataDir);
 *   try { ... } finally { await releaseLock(lock); }
 */

import { mkdirSync, existsSync, readFileSync, writeFileSync, rmSync, statSync } from 'fs';
import { join } from 'path';

const LOCK_DIR_NAME = '.gbrain-lock';
const LOCK_FILE = 'lock';
// NOTE: there is deliberately no age-based staleness threshold any more.
// A lock is stale only when its owner PID is dead. A long-lived `gbrain mcp`
// daemon legitimately holds the lock for days; force-stealing it by age
// corrupts the PGLite heap ("unexpected chunk number N for toast value ...").
// 2026-12-10 incident. Use `gbrain-exclusive` to yield the lock deliberately.

export interface LockHandle {
  lockDir: string;
  acquired: boolean;
}

function getLockDir(dataDir: string | undefined): string {
  // Use the parent of the data dir for the lock, or a temp location for in-memory
  if (!dataDir) {
    // In-memory PGLite — no concurrent access possible since it's process-scoped
    // Return a sentinel that we skip
    return '';
  }
  return join(dataDir, LOCK_DIR_NAME);
}

function isProcessAlive(pid: number): boolean {
  try {
    // Sending signal 0 checks existence without actually sending a signal
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Attempt to acquire an exclusive lock on the PGLite data directory.
 * Returns { acquired: true } if the lock was obtained, { acquired: false } otherwise.
 * Stale locks (from dead processes) are automatically cleaned up.
 */
export async function acquireLock(dataDir: string | undefined, opts?: { timeoutMs?: number }): Promise<LockHandle> {
  const lockDir = getLockDir(dataDir);

  // In-memory PGLite — no lock needed (process-scoped, can't be shared)
  if (!lockDir) {
    return { lockDir: '', acquired: true };
  }

  // `lockDir` being set implies `dataDir` is set (see getLockDir), but TS
  // can't derive that across helper boundaries.
  mkdirSync(dataDir as string, { recursive: true });

  // Fail fast by default. A CLI that can't get the lock is almost always a
  // signal that the long-lived daemon owns the DB, so waiting 30s only makes
  // the user think gbrain hung. The daemon itself opts into a long timeout via
  // GBRAIN_LOCK_TIMEOUT_MS so it can still ride out a slow predecessor.
  const timeoutMs = opts?.timeoutMs ?? envLockTimeoutMs();
  const startTime = Date.now();
  const retryDelayMs = Math.max(10, Math.min(50, Math.floor(timeoutMs / 4) || 10));

  while (Date.now() - startTime < timeoutMs) {
    // Check for stale lock first
    if (existsSync(lockDir)) {
      const lockPath = join(lockDir, LOCK_FILE);
      try {
        const lockData = JSON.parse(readFileSync(lockPath, 'utf-8'));
        const lockPid = lockData.pid as number;

        // Is the locking process still alive?
        if (!isProcessAlive(lockPid)) {
          // Stale lock — clean it up
          try { rmSync(lockDir, { recursive: true, force: true }); } catch { /* race condition, try again */ }
        } else {
          // Lock is held by a live process — wait and retry. Never steal by age.
          await new Promise(r => setTimeout(r, retryDelayMs));
          continue;
        }
      } catch {
        // Corrupt lock file — remove it
        try { rmSync(lockDir, { recursive: true, force: true }); } catch { /* race condition */ }
      }
    }

    // Try to acquire lock (atomic mkdir)
    try {
      mkdirSync(lockDir, { recursive: false });
      // We got the lock — write our PID
      const lockPath = join(lockDir, LOCK_FILE);
      writeFileSync(lockPath, JSON.stringify({
        pid: process.pid,
        acquired_at: Date.now(),
        command: process.argv.slice(1).join(' '),
      }), { mode: 0o644 });

      return { lockDir, acquired: true };
    } catch (e: unknown) {
      // mkdir failed — someone else grabbed it between our check and mkdir
      // This is fine, we'll retry
      if (Date.now() - startTime >= timeoutMs) {
        // Timeout — report which process holds the lock
        const lockPath = join(lockDir, LOCK_FILE);
        try {
          const lockData = JSON.parse(readFileSync(lockPath, 'utf-8'));
          throw new Error(lockBusyMessage(`process ${lockData.pid} (command: ${lockData.command}) has held it since ${new Date(lockData.acquired_at).toISOString()}`));
        } catch (readErr) {
          if (readErr instanceof Error && readErr.message.startsWith('GBrain')) throw readErr;
          throw new Error(lockBusyMessage('another process is using it'));
        }
      }
      // Brief wait before retry
      await new Promise(r => setTimeout(r, retryDelayMs));
    }
  }

  // Loop expired while another live process still owned the lock.
  let detail = 'another process is using it';
  try {
    const lockData = JSON.parse(readFileSync(join(lockDir, LOCK_FILE), 'utf-8'));
    detail = `process ${lockData.pid} (command: ${lockData.command}) has held it since ${new Date(lockData.acquired_at).toISOString()}`;
  } catch { /* lock vanished or unreadable — keep the generic detail */ }
  throw new Error(lockBusyMessage(detail));
}

function envLockTimeoutMs(): number {
  const raw = Number(process.env.GBRAIN_LOCK_TIMEOUT_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : 300;
}

/**
 * Never tell anyone to delete the lock directory by hand: doing that while a
 * live process still owns the PGlite heap corrupts it (2026-12-10 incident).
 * Point at the two safe exits instead.
 */
function lockBusyMessage(detail: string): string {
  return (
    `GBrain: the database is busy — ${detail}. ` +
    `If the gbrain daemon is running, it already owns the database and you don't need to do anything: ` +
    `this command will use it automatically once it is up (check with \`gbrain doctor\`). ` +
    `Do NOT delete .gbrain-lock by hand; that corrupts the PGlite data directory.`
  );
}

/**
 * Release a previously acquired lock.
 */
export async function releaseLock(lock: LockHandle): Promise<void> {
  if (!lock.lockDir || !lock.acquired) return;

  try {
    rmSync(lock.lockDir, { recursive: true, force: true });
  } catch {
    // Lock file already removed (e.g., by stale cleanup) — that's fine
  }
}
