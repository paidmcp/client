import { closeSync, openSync, statSync, unlinkSync } from "node:fs";

const LOCK_TIMEOUT_MS = 5_000;
const STALE_LOCK_MS = 30_000;

/**
 * Runs `fn` while holding `<path>.lock`, so separate paidmcp processes (one
 * runs per MCP server and per client window) never read and write the same
 * state file at once. A lock older than 30 seconds is taken to be left over
 * from a crashed process and removed.
 */
export function withFileLock<T>(path: string, what: string, fn: () => T): T {
  const lockPath = `${path}.lock`;
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let fd: number | undefined;
  while (fd === undefined) {
    try {
      fd = openSync(lockPath, "wx", 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > STALE_LOCK_MS) {
          unlinkSync(lockPath);
          continue;
        }
      } catch {
        continue; // lock vanished between checks
      }
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for ${what} lock ${lockPath}`);
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    return fn();
  } finally {
    closeSync(fd);
    try {
      unlinkSync(lockPath);
    } catch {
      // already removed
    }
  }
}
