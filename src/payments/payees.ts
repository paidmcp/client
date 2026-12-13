import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { withFileLock } from "./lock.js";

/** Per server (its host), per network: the addresses it has been paid at. */
type PayeeFile = {
  version: 1;
  servers: Record<string, Record<string, string[]>>;
};

/** How many addresses to remember for one server on one network. */
const MAX_ADDRESSES = 10;

/**
 * Remembers where each server has been paid, so a payment to a different
 * address can be shown to the user before it is signed. A server whose
 * payment address suddenly changes may have been taken over, or its listing
 * may point somewhere new.
 *
 * The first address seen for a server is trusted. EVM addresses compare
 * without regard to case; Solana addresses compare exactly.
 */
export class PayeeBook {
  constructor(private readonly path: string) {}

  /**
   * The addresses this server was paid at before on this network, when
   * `address` is not one of them. Undefined for a known address and for a
   * server never paid on this network.
   */
  changedFrom(
    server: string,
    network: string,
    address: string,
  ): string[] | undefined {
    const known = this.read().servers[server]?.[network] ?? [];
    if (known.length === 0) return undefined;
    const wanted = normalize(network, address);
    return known.includes(wanted) ? undefined : known;
  }

  /**
   * Records that this server was paid at this address. The file is read and
   * written under the same lock as the spend ledger, so two processes that
   * pay at once cannot drop each other's addresses.
   */
  remember(server: string, network: string, address: string): void {
    const wanted = normalize(network, address);
    // Most payments go to a known address: no need to wait for the lock.
    if (this.read().servers[server]?.[network]?.includes(wanted)) return;
    withFileLock(this.path, "payee file", () => {
      const file = this.read();
      const networks = (file.servers[server] ??= {});
      const known = (networks[network] ??= []);
      if (known.includes(wanted)) return;
      networks[network] = [...known, wanted].slice(-MAX_ADDRESSES);
      const tmp = `${this.path}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(file, null, 2), { mode: 0o600 });
      renameSync(tmp, this.path);
    });
  }

  private read(): PayeeFile {
    if (!existsSync(this.path)) return { version: 1, servers: {} };
    try {
      const parsed = JSON.parse(readFileSync(this.path, "utf8")) as PayeeFile;
      return { version: 1, servers: parsed.servers ?? {} };
    } catch {
      // An unreadable file must not quietly forget every known address.
      throw new Error(
        `Payee file ${this.path} is unreadable. Fix or delete it to continue.`,
      );
    }
  }
}

const normalize = (network: string, address: string) =>
  network.startsWith("eip155:") ? address.toLowerCase() : address;
