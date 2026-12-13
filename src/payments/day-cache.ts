import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { withFileLock } from "./lock.js";

export const DAY_MS = 24 * 60 * 60_000;

type CacheFile<T> = {
  version: 1;
  entries: Record<string, { expires: number; value: T }>;
};

/**
 * A small JSON cache in ~/.paidmcp that every paidmcp process on the machine
 * shares, for answers that do not need asking again on every payment. Each
 * entry expires on its own. It is only a cache: a missing or unreadable file
 * reads as empty, and a failed write is ignored, so it can never stop a
 * payment or let one through.
 */
export class DayCache<T> {
  constructor(
    private readonly path: string,
    private readonly opts: {
      maxEntries?: number;
      now?: () => number;
    } = {},
  ) {}

  get(key: string): T | undefined {
    const entry = this.read().entries[key];
    if (typeof entry?.expires !== "number" || entry.expires <= this.now()) {
      return undefined;
    }
    return entry.value;
  }

  set(key: string, value: T, ttlMs = DAY_MS): void {
    try {
      withFileLock(this.path, "cache", () => {
        const file = this.read();
        const now = this.now();
        file.entries[key] = { expires: now + ttlMs, value };
        const kept = Object.entries(file.entries)
          .filter(([, entry]) => entry.expires > now)
          .sort(([, a], [, b]) => b.expires - a.expires)
          .slice(0, this.opts.maxEntries ?? 2_000);
        const tmp = `${this.path}.${process.pid}.tmp`;
        writeFileSync(
          tmp,
          JSON.stringify({ version: 1, entries: Object.fromEntries(kept) }),
          { mode: 0o600 },
        );
        renameSync(tmp, this.path);
      });
    } catch {
      // Only a cache: the answer is asked for again next time.
    }
  }

  private now(): number {
    return (this.opts.now ?? Date.now)();
  }

  private read(): CacheFile<T> {
    try {
      if (!existsSync(this.path)) return { version: 1, entries: {} };
      const parsed = JSON.parse(readFileSync(this.path, "utf8")) as Partial<
        CacheFile<T>
      >;
      const entries = parsed?.entries;
      return {
        version: 1,
        entries:
          entries && typeof entries === "object" && !Array.isArray(entries)
            ? entries
            : {},
      };
    } catch {
      return { version: 1, entries: {} };
    }
  }
}
