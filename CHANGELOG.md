# Changelog

All notable changes to `paidmcp-client`, newest first. Versions follow [Semantic Versioning](https://semver.org/). Each entry starts with a one-line summary; "Upgrade notes" lists anything you need to do when you update.

## 0.9.0 (2026-12-13)

Checks of the address being paid: never a sanctioned or frozen wallet, and never another wallet than the one a server's listing names.

### Added

- In directory mode, a payment is refused when the listing names the server's wallet for the payment's chain (the new optional `payTo` field of directory.json) and the server asks to be paid at another address. The refusal names both addresses. A listing without a wallet for that chain is checked as before.
- `run` and `call` look the endpoint up in the directory. A listed endpoint gets the same limits as in directory mode: never more than a tool's listed price, a tool with no listed price only if it is free, and only to the listed wallet. `--directory-url <url>` looks endpoints up in another directory.
- Payments to an address on the US Treasury OFAC SDN list are refused. The list's EVM and Solana addresses ship with the client, with the list's source and date; nothing is looked up online. `npm run update-sanctions` regenerates the list from the Treasury's current sdn.xml.
- Payments to an address the free on-chain sanctions oracle lists are refused, on Base, Polygon, Arbitrum, Optimism and Base Sepolia, the chains where it is deployed.
- Payments to a frozen wallet are refused: an address on the USDC blacklist, on the USDT0 blocklist on Plasma, or whose USDC token account on Solana is frozen.
- When a server publishes its wallets at `/.well-known/x402` and has no listed wallet for the chain, a payment to an address that file does not name is refused. The file is read only from the server being paid. It is a weaker signal than a listing, since whoever controls the server controls both.
- These answers are kept for a day, in `~/.paidmcp/payee-checks.json` and `~/.paidmcp/seller-wallets.json`.

### Changed

- When a chain's RPC cannot answer a check, the payment goes ahead and the proxy log says the check was skipped. A missing or unreadable wallet file is ignored without a message.
- `~/.paidmcp/payees.json` (`confirmPayeeChange`) is now written under the same lock as the spend ledger, so two proxies that pay at once cannot lose each other's addresses. `confirmPayeeChange` is still off by default.

### Upgrade notes

- Nothing to set: the checks are on for everyone and need no config.
- If you use `run` or `call` with a server listed on paidmcp.dev, its listed prices now apply, as they do in directory mode. A call to one of its tools that the listing does not price is refused unless the tool is free.

## 0.8.0 (2026-12-08)

A new command, `call`, makes one paid tool call from the terminal, and two optional safety settings: a daily cap per server and a check when a server's payment address changes.

### Added

- `call <endpoint>` lists a server's tools with their arguments, and their prices when the server publishes a price list. It is free and needs no wallet.
- `call <endpoint> <tool> '<json arguments>'` makes that one call and pays for it from your wallet, with the same caps, daily total and payment checks as the proxy. The result is printed on stdout and everything else on stderr. The exit code is 1 when the call fails or a payment is refused.
- A payment at or above `confirmAboveUsdt` asks `[y/N]` on the terminal. With no terminal to ask on, such as in a script, it is refused. It is never approved silently.
- `maxPerServerDailyUsdt` (not set by default) caps what one server can be paid per UTC day, across every proxy on the machine. A call past it is refused with the setting named.
- `confirmPayeeChange` (off by default) remembers the address each server is paid at, per chain, in `~/.paidmcp/payees.json`. A payment to a different address needs your approval whatever its amount, and is refused without it.
- `spend` lists what each server was paid today.

### Changed

- A server that refuses the client's MCP revision is now named as that in `run`, `call`, `doctor` and directory mode, with the revisions it accepts, in place of a raw JSON error. A server on MCP revision 2026-07-28 still answers this client unless its owner has switched off serving older clients; the 14 listed servers that could be reached on 6 December all answer it.
- `doctor` asks a server for the same MCP revision the proxy does (2025-11-25, was 2025-06-18), so its endpoint check matches what a real connection gets.
- The spend ledger also records today's total per server. An older version of the client still reads the file, but drops those per-server totals when it writes to it.

### Upgrade notes

- Nothing to do. Existing settings, caps and payment checks are unchanged, and the two new settings are off until you set them.

## 0.7.0 (2026-12-06)

Directory mode: one MCP config entry that finds and pays any server listed on paidmcp.dev.

### Added

- `directory` runs one proxy for the whole directory. Your agent gets three tools: `search_paid_tools` (free) finds listed tools with their price per call and what your caps do with it, `describe_paid_tool` (free) reads a tool's input schema from its server, and `call_paid_tool` calls the tool and pays for it.
- In directory mode a payment is refused when the server asks for more than the tool's listed price. A tool with no listed price can be called only if it is free.
- `connect` with no endpoint prints the config for directory mode.
- `directory --url <url>` reads another directory with the same format (https only).

### Changed

- In directory mode the session cap covers every server reached through that one entry. `run` is unchanged: one session cap per server.
- `server.json` now starts directory mode, so an install from the MCP registry needs no endpoint.

### Upgrade notes

- Nothing to do. Existing `run` entries, settings, caps and payment checks work as before.

## 0.6.0 (2026-12-06)

Two new commands, `fund` and `spend`, and `doctor` now compares a server's prices with your caps.

### Added

- `fund` shows each wallet address with the token and chain it takes. In test mode it points to the faucet for free test USDC on Base Sepolia and Solana devnet.
- `spend` shows what was spent today against the daily cap, and the total for each of the last 14 days, from the local ledger.
- `doctor <endpoint>` reads the server's price list when it publishes one (servers built from paidmcp/template do, at `/mcp/tools`) and names the tools priced above your per-call cap and the tools that will wait for approval. It calls no tool and pays nothing.
- `server.json` and the `mcpName` field in `package.json`, so the client can be listed in the official MCP registry as `io.github.paidmcp/client`.

### Changed

- `wallet` says so when every balance is zero and points to `fund`. `init` ends with the next step instead of a general note.
- The npm description and keywords say what the client is for.

### Upgrade notes

- Nothing to do. No setting, cap or payment check changed.

## 0.5.0 (2026-12-03)

Pay on Solana, Polygon, Arbitrum and Optimism, with the same caps and approvals as on Base.

### Added

- Pays on more chains: USDC on Polygon, Arbitrum, Optimism and Solana in live mode, and USDC on Solana devnet in test mode, next to USDC on Base and USDT0 on Plasma. The same caps and approvals cover every chain.
- A Solana address from the same seed phrase (`m/44'/501'/0'/0'`, the account Phantom and Solflare open). `wallet` and `init` show it.
- On Solana the server's facilitator pays the network fee, so the wallet needs only USDC, never SOL.
- Config: `networks` limits which chains are used; `rpcUrls` sets an RPC per chain (https only, except localhost). An older `baseRpcUrl` or `plasmaRpcUrl` over plain http still works, with a warning.

### Changed

- Requires Node.js 20.18 or newer (needed by the Solana library).
- When a server accepts several chains, the cheapest option you can afford is paid, preferring Base on a tie.
- Balances are read in parallel and cached for 15 seconds, instead of queried on every tool call.
- A refused offer in a supported token now says why (for example a missing Solana fee payer).
- `wallet` and `init` print `EVM address:` and `Solana address:` instead of `Address:`, and list a balance per chain.

### Security

- Only the plain x402 `exact` flow is signed. Solana mints are compared exactly (base58 is case-sensitive). On Solana the server's facilitator must pay the network fee; an offer that names this wallet as fee payer is refused. EVM payments to the zero address are refused.
- Dependencies: `cross-spawn` updated to 7.1.2. The `ws` advisory comes through ethers and viem; it affects WebSocket connections only, and the client uses plain HTTP RPC, so that code is never loaded. (The repository pins `ws` 8.23.1 with an npm override, which does not apply to installs from npm.)

### Removed

- The `scripts/` debug and smoke scripts. They signed payments with the configured wallet outside the client's caps, and the smoke test no longer matched the config format.

### Upgrade notes

- Check `node --version`: 20.18 or newer is required.
- Your config keeps working as it is. Every chain available in your mode is used unless you set `networks`, for example `["base"]` to keep paying on Base only.
- Scripts that read the `Address:` line from `wallet` should read `EVM address:` instead.

## 0.4.2 (2026-11-29)

Refused payments now explain why, in plain words.

### Fixed

- A refused payment now comes back as a tool error that gives the server's reason, with common x402 codes in plain words. HTTP 402 refusals no longer surface as raw transport errors, and the reason in a `PAYMENT-REQUIRED` header is read.

## 0.4.1 (2026-11-20)

Only tool calls are ever paid.

### Fixed

- Only `tools/call` requests are paid. A server that answers every request with HTTP 402 was also paid for the MCP event stream on every connect.

## 0.4.0 (2026-11-18)

Pays servers that ask for payment inside a tool result, not only over HTTP 402.

### Added

- Pays x402 requests inside MCP tool results: the official x402 MCP transport (`_meta["x402/payment"]`) and payment links (`{ url, status: 402, challenge }`, same host and https only).
- Releases publish automatically when the version in `package.json` changes.

## 0.3.0 (2026-11-18)

Never pays without approval, and caps now hold across sessions and parallel calls.

### Added

- `maxDailyUsdt`: a daily cap (default $10) shared by every proxy on the machine, kept in `~/.paidmcp/spend-ledger.json`.

### Security

- Payments at or above `confirmAboveUsdt` are approved through the MCP client's prompt, never silently.
- Only USDC on Base and, in live mode, USDT0 on Plasma are paid, with the exact scheme, a valid payee and at most 10 minutes of validity.
- Caps are reserved before signing, so parallel calls cannot exceed them.
- Endpoints must use https (http only for localhost).
- `wallet:import` validates the seed phrase, reads it from stdin, and keeps config files at mode 600.

### Upgrade notes

- If your MCP client cannot show approval prompts, payments at or above `confirmAboveUsdt` (default $0.05) are now refused with an explanation. Raise `confirmAboveUsdt` if you want them to go through without a prompt.
- Endpoints over plain http are refused unless they are on localhost.

## 0.2.0 (2026-05-31)

Test mode by default, spend caps, and two new commands.

### Added

- `networkMode`: new configs start in test mode on Base Sepolia, so trying the client costs nothing. Set `"live"` to pay for real.
- Spend caps: `maxPerCallUsdt` (default $0.25) and `maxSessionUsdt` (default $5), plus `confirmAboveUsdt` (default $0.05) for payments that should ask first.
- `wallet:import` to use an existing seed phrase, and `doctor <endpoint>` to check the config and reach an endpoint.

### Changed

- `connect` prints a config that runs `npx paidmcp-client`, instead of a path into a local checkout.
- Overwriting an existing wallet needs an explicit confirmation, and the old config is backed up first.

## 0.1.0 (2026-05-30)

First release: a local stdio proxy that lets Cursor and Claude Desktop call paid MCP servers over x402.

### Added

- `init` creates a local wallet in `~/.paidmcp/config.json`; `wallet` shows its address and balances.
- `connect <endpoint>` prints the MCP config to paste into your client; `run <endpoint>` is the proxy that config starts.
- Pays x402 requests in USDC on Base and USDT0 on Plasma.
