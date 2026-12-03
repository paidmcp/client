# Changelog

All notable changes to `paidmcp-client`. Versions follow [Semantic Versioning](https://semver.org/).

## 0.5.0

### Added

- Pays on more chains: USDC on Polygon, Arbitrum, Optimism and Solana in live mode, and USDC on Solana devnet in test mode, next to USDC on Base and USDT0 on Plasma. The same caps and approvals cover every chain.
- A Solana address from the same seed phrase (`m/44'/501'/0'/0'`, the account Phantom and Solflare open). `wallet` and `init` show it.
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

## 0.4.2 (2026-11-29)

### Fixed

- A refused payment now comes back as a tool error that gives the server's reason, with common x402 codes in plain words. HTTP 402 refusals no longer surface as raw transport errors, and the reason in a `PAYMENT-REQUIRED` header is read.

## 0.4.1 (2026-11-20)

### Fixed

- Only `tools/call` requests are paid. A server that answers every request with HTTP 402 was also paid for the MCP event stream on every connect.

## 0.4.0 (2026-11-18)

### Added

- Pays x402 requests inside MCP tool results: the official x402 MCP transport (`_meta["x402/payment"]`) and payment links (`{ url, status: 402, challenge }`, same host and https only).
- Releases publish automatically when the version in `package.json` changes.

## 0.3.0 (2026-11-18)

### Security

- Payments at or above `confirmAboveUsdt` are approved through the MCP client's prompt, never silently.
- Only USDC on Base and, in live mode, USDT0 on Plasma are paid, with the exact scheme, a valid payee and at most 10 minutes of validity.
- Caps are reserved before signing; new `maxDailyUsdt` cap shared by all proxies on the machine.
- Endpoints must use https (http only for localhost).
- `wallet:import` validates the seed phrase, reads it from stdin, and keeps config files at mode 600.

## 0.2.0 (2026-05-31)

## 0.1.0 (2026-05-30)

- First release.
