# paidmcp-client

[![npm version](https://img.shields.io/npm/v/paidmcp-client)](https://www.npmjs.com/package/paidmcp-client)
[![license](https://img.shields.io/npm/l/paidmcp-client)](LICENSE)

`paidmcp-client` lets Claude Desktop, Cursor and Claude Code pay for MCP tools per call. It is a local wallet and MCP proxy for paid ([x402](https://www.x402.org)) MCP servers: your agent calls a tool, the proxy pays the quoted price in stablecoins, and the result comes back. No signup and no API keys.

Every payment is checked against limits you set before anything is signed:

- a cap per call, per session and per day
- an approval prompt for larger payments
- a fixed list of tokens, chains and payment types it will sign, and a refusal for everything else
- a check of the address being paid: never a sanctioned or frozen wallet, and never another wallet than the one the server's listing names

Find servers to use it with at [paidmcp.dev](https://paidmcp.dev), or let your agent find them: [directory mode](#directory-mode) is one config entry that searches and pays any listed server. The proxy is optional: an MCP client that speaks x402 itself can connect to a server's `/mcp` directly.

## Requirements

- Node.js 20.18+ (22 recommended)
- npm

## Install

Use one of these options:

```bash
# run without installing globally
npx paidmcp-client --help

# or install globally
npm install -g paidmcp-client
```

After global install, use the `paidmcp` command directly:

```bash
paidmcp --help
```

## Quick start

1. Create a local payer wallet config:

```bash
npx paidmcp-client init
```

This creates `~/.paidmcp/config.json` with:

- your seed phrase
- testnet defaults (Base Sepolia and Solana devnet) plus spend guardrails

2. Check your wallet addresses and balances (one EVM address for every EVM chain, and a Solana address):

```bash
npx paidmcp-client wallet
```

3. Fund the wallet. In test mode the tokens are free:

```bash
npx paidmcp-client fund
```

This prints each address with the token and chain it takes, and the faucet that gives test USDC for Base Sepolia and Solana devnet.

4. Connect to your paid MCP endpoint:

```bash
npx paidmcp-client connect https://your-mcp-host.dev
```

5. Add the printed snippet to your MCP client config (Cursor or Claude Desktop).

To reach every server listed on [paidmcp.dev](https://paidmcp.dev) from one config entry instead, see [Directory mode](#directory-mode).

### Try a call from the terminal first

You do not need an MCP client to make a paid call. `call` with only an endpoint lists the server's tools, with prices when the server publishes them. With a tool name and its arguments as one JSON object, it makes that one call and pays for it:

```bash
npx paidmcp-client call https://your-mcp-host.dev
npx paidmcp-client call https://your-mcp-host.dev get_price '{"symbol":"BTC"}'
```

It is the same wallet, caps, daily total and payment checks as the proxy. A payment at or above `confirmAboveUsdt` asks `[y/N]` on the terminal; when there is no terminal to ask on (a script, a pipe), it is refused, never approved silently. The result goes to stdout and everything else to stderr, so the output can be piped. The exit code is 1 when the call fails or a payment is refused.

If you run a paid server, this is also a quick way to test it end to end.

## Directory mode

One entry in your MCP config that can find and pay any server listed on [paidmcp.dev](https://paidmcp.dev), with no restart or new config per server:

```json
{
  "mcpServers": {
    "paidmcp": {
      "command": "npx",
      "args": ["paidmcp-client", "directory"]
    }
  }
}
```

`npx paidmcp-client connect` (with no endpoint) prints this snippet. Your agent gets three tools:

| Tool                 | What it does                                                                                  | Cost                 |
| -------------------- | --------------------------------------------------------------------------------------------- | -------------------- |
| `search_paid_tools`  | searches the listed tools and returns each one's server, price per call and what your caps do | free                 |
| `describe_paid_tool` | reads a tool's input schema from its server                                                   | free                 |
| `call_paid_tool`     | calls the tool and pays for it from your wallet                                               | the tool's own price |

Every payment goes through the same checks as `run`: the per-call, session and daily caps, the approval prompt, the fixed list of tokens and chains, and the [payment address checks](#payment-address-checks). Directory mode adds these:

- **Never more than the listed price.** If a server asks for more than the price its listing shows, the payment is refused and nothing is signed. A tool with no listed price can be called only if it is free.
- **Only the listed wallet.** When a listing names the server's wallet for a chain (`payTo`), a payment on that chain to any other address is refused, and the refusal names both addresses. A listing with no wallet for that chain sets no limit.
- **Listed servers only.** A server is reached only if it is in the directory, at the `https` endpoint listed there.
- **One session cap for everything.** `maxSessionUsdt` covers all the servers this entry reaches, where separate `run` entries have a session cap each. The daily cap is shared by all of them, as always.

A `run` or `call` endpoint that is listed in the directory gets the listed price and the listed wallet checks too: the client looks the endpoint up in the same directory (and keeps it for ten minutes). An endpoint that is not listed, or a directory that cannot be read, works as before. Pass `--directory-url <url>` to `run` or `call` to look endpoints up in a directory of your own.

The directory is read from `https://paidmcp.dev/directory.json` and kept for ten minutes. To use a directory of your own with the same format, pass `--url https://your-host/directory.json` (https only).

Listed servers charge real stablecoins, so directory mode is mostly useful in live mode. In test mode, a server that charges on mainnet is refused with nothing paid; free trial calls still work.

## CLI commands

```bash
npx paidmcp-client init
npx paidmcp-client wallet
npx paidmcp-client fund
npx paidmcp-client spend
npx paidmcp-client wallet:import --force --confirm OVERWRITE_PAIDMCP_CONFIG < seed.txt
npx paidmcp-client doctor <endpoint>
npx paidmcp-client call <endpoint> [tool] [arguments]
npx paidmcp-client connect [endpoint]
npx paidmcp-client run <endpoint> [--directory-url <url>]
npx paidmcp-client directory
```

| Command                              | What it does                                                                                                         |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `init`                               | creates the wallet and `~/.paidmcp/config.json`, in test mode                                                        |
| `wallet`                             | shows your addresses, balances and caps                                                                              |
| `fund`                               | shows where to send funds, and where to get free test USDC                                                           |
| `spend`                              | shows what was spent today against the daily cap, and on recent days                                                 |
| `wallet:import`                      | uses an existing seed phrase instead of a new one                                                                    |
| `doctor <endpoint>`                  | checks the config and the endpoint, and compares the server's prices with your caps                                  |
| `call <endpoint> [tool] [arguments]` | lists a server's tools, or makes one paid call from the terminal ([try a call](#try-a-call-from-the-terminal-first)) |
| `connect [endpoint]`                 | prints the config to paste into your MCP client: for one server, or for directory mode when no endpoint is given     |
| `run <endpoint>`                     | the proxy for one server; your MCP client starts it                                                                  |
| `directory`                          | the proxy for every listed server ([directory mode](#directory-mode)); your MCP client starts it                     |

Examples:

```bash
npx paidmcp-client connect http://localhost:4021
npx paidmcp-client run https://your-mcp-host.dev
```

Endpoints must use `https://` (plain `http://` is only allowed for `localhost`), so nobody on the network can change where a payment goes.

## Spend controls

Set in `~/.paidmcp/config.json` (amounts in US dollars):

| Setting                 | Default | What it does                                                                                  |
| ----------------------- | ------- | --------------------------------------------------------------------------------------------- |
| `maxPerCallUsdt`        | `0.25`  | Never pay more than this for one call                                                         |
| `maxSessionUsdt`        | `5`     | Total per running proxy (resets when the MCP client restarts it)                              |
| `maxDailyUsdt`          | `10`    | Total per UTC day across all proxies on this machine (kept in `~/.paidmcp/spend-ledger.json`) |
| `confirmAboveUsdt`      | `0.05`  | Payments at or above this need your approval                                                  |
| `maxPerServerDailyUsdt` | not set | When set: total one server can be paid per UTC day, across all proxies on this machine        |
| `confirmPayeeChange`    | `false` | When `true`: ask before paying a server at an address it was not paid at before               |

See what has been spent:

```bash
npx paidmcp-client spend
```

It prints today's total against the daily cap, what each server was paid today, and the total for each of the last 14 days. Nothing is sent anywhere; the totals come from the local ledger.

Check a server's prices against your caps before you connect:

```bash
npx paidmcp-client doctor https://your-mcp-host.dev
```

For servers that publish a price list (every server built from [paidmcp/template](https://github.com/paidmcp/template) does), `doctor` names the tools that cost more than your per-call cap and the tools that will wait for your approval. It calls no tool and pays nothing.

How payments are checked:

- **Approval:** the proxy asks through your MCP client's approval prompt (MCP elicitation). If the client cannot show prompts, the payment is refused with an explanation. It is never approved silently. To allow larger payments without a prompt, raise `confirmAboveUsdt`.
- **A cap per server (optional):** set `maxPerServerDailyUsdt` and no single server can take more than that in a day, whatever the session and daily caps still allow. It is most useful with [directory mode](#directory-mode), where one entry reaches every listed server.
- **A changed payment address (optional):** with `"confirmPayeeChange": true`, the client remembers the address each server is paid at, per chain, in `~/.paidmcp/payees.json`. The first address is trusted. A payment to a different one needs your approval whatever its amount, and the prompt shows the old and new address. Without approval it is refused. Leave this off for servers that use a new payment address for every call.
- **Tokens:** only the stablecoins in the table below, at their official contract addresses (the same ones the x402 libraries use). A server asking for any other token, or for a token on another chain's contract, is refused.
- **Caps are reserved before signing,** so parallel calls and multiple proxies cannot exceed them. They apply to all chains together. A signed payment counts toward the caps even if the server never collects it.
- **Only the plain x402 `exact` payment** (one transfer of the quoted amount, valid for at most 10 minutes) is signed. On Solana the server's facilitator must pay the network fee: an offer that names your own wallet as fee payer is refused, so you never need SOL.
- **Test mode only pays on testnets.**

## Payment address checks

Before anything is signed, the address a server asks to be paid at is checked. These checks are always on, need no setting and cost nothing. A refused payment is a tool error that says which check refused it and names the address.

| Check                    | Refuses a payment when                                                                                                                                                                                    |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Listed wallet            | the server is listed with a wallet for the payment's chain, and asks to be paid somewhere else (directory mode, and `run` / `call` for a listed endpoint)                                                 |
| Sanctions list           | the address is on the US Treasury OFAC SDN list. The list's EVM and Solana addresses ship with the client (`src/data/sanctioned-addresses.json`, with its source and date); nothing is looked up online   |
| Sanctions oracle         | the free on-chain sanctions oracle lists the address, on Base, Polygon, Arbitrum and Optimism (and Base Sepolia), where it is deployed                                                                    |
| Frozen wallet            | the token's issuer froze the address, so the money could never be spent: the USDC blacklist (`isBlacklisted`), the USDT0 blocklist on Plasma (`isBlocked`), or a frozen USDC token account on Solana      |
| The seller's wallet file | the server publishes its wallets at `/.well-known/x402`, names at least one for the payment's network, and the address asked for is not among them. Only for chains where the server has no listed wallet |

How they behave:

- **Nothing new leaves your machine.** The on-chain checks use the RPC the client already uses for balances (your `rpcUrls`, or the default public RPC). The wallet file is read only from the server being paid, never from anyone else, with a 3 second timeout and no redirects.
- **A check that cannot run never blocks a payment.** When an RPC fails, the payment goes ahead and the proxy log says that check was skipped. A wallet file that is missing, unreadable, larger than 256 KB or names no wallet for the network is ignored without a message.
- **Answers are kept for a day,** per address in `~/.paidmcp/payee-checks.json` and per server in `~/.paidmcp/seller-wallets.json`, so they are not asked again on every call. Before a payment is refused because of a stored copy of a wallet file, the file is read again, so a seller who just changed wallets is not refused for a day.
- **The seller's wallet file is a weaker signal than a listing.** Whoever controls the server controls both its payment requests and that file. It catches a payment request that changed without the file (a misconfigured or compromised payment setup), not a seller who changes both. There is no settled format for it, so the client reads it conservatively: only objects with a `payTo` and a network it pays on count, at most eight levels deep, and example sections and placeholder addresses (`0x1111…`) are ignored.
- **The sanctions list is as current as your client version.** It is regenerated from the Treasury's list before each release. The on-chain oracle, where deployed, is updated independently of the client.

## Networks

| Chain    | Token | Test mode     | Live mode |
| -------- | ----- | ------------- | --------- |
| Base     | USDC  | Base Sepolia  | yes       |
| Polygon  | USDC  | no            | yes       |
| Arbitrum | USDC  | no            | yes       |
| Optimism | USDC  | no            | yes       |
| Plasma   | USDT0 | no            | yes       |
| Solana   | USDC  | Solana devnet | yes       |

Set `"networkMode": "live"` to pay on mainnet. RPC URLs and token addresses follow the mode automatically.

The seed phrase gives you one EVM address (`m/44'/60'/0'/0/0`, shared by every EVM chain) and one Solana address (`m/44'/501'/0'/0'`, the same account Phantom and Solflare open for that phrase). Each chain pays from its own balance. When a server accepts several chains, the proxy pays with the cheapest option you can afford, preferring the chain listed first in the table on a tie.

Optional settings:

| Setting    | Example                                  | What it does                                                                                              |
| ---------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `networks` | `["base", "solana"]`                     | Pay only on these chains. Default: every chain of the mode.                                               |
| `rpcUrls`  | `{ "solana": "https://my-rpc.example" }` | Use your own RPC for a chain (`base`, `polygon`, `arbitrum`, `optimism`, `plasma`, `solana`). https only. |

The defaults are public RPCs. They are used to read balances (cached for 15 seconds) and, on Solana, to build the transfer. A private RPC is faster and more reliable, especially for Solana.

## Supported payment styles

Paid MCP servers ask for payment in different ways. The proxy handles all three that appear on [paidmcp.dev](https://paidmcp.dev), with the same caps and approvals:

| Style                                                                                                       | How the server asks                                  | How the proxy pays                                                              |
| ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------- |
| HTTP 402 (e.g. [paidmcp/template](https://github.com/paidmcp/template))                                     | the `/mcp` request gets HTTP 402                     | retries the request with a `PAYMENT-SIGNATURE` header                           |
| x402 MCP transport ([official spec](https://github.com/coinbase/x402/blob/main/specs/transports-v2/mcp.md)) | a tool result containing `{ x402Version, accepts }`  | retries the tool call once with `_meta["x402/payment"]`                         |
| Payment link                                                                                                | a tool result with `{ url, status: 402, challenge }` | pays that URL over HTTP 402 and returns its response (same host and https only) |

The proxy pays at most once per tool call. If a server asks again after being paid, the call fails with an explanation instead of paying again.

## paidmcp-client or @x402/mcp?

[`@x402/mcp`](https://www.npmjs.com/package/@x402/mcp) is the official library for adding x402 payments to MCP client or server code that you write yourself.

`paidmcp-client` is a program you run, for MCP clients you did not write: Claude Desktop, Cursor, Claude Code and anything else that starts a local MCP server. It uses the official x402 libraries to sign payments, and adds what a person handing a wallet to an agent needs: session and daily caps that hold across restarts and parallel calls, approval prompts, and the checks listed under [Spend controls](#spend-controls).

## Configure Cursor or Claude Desktop

Generate a config snippet for a paid MCP endpoint:

```bash
npx paidmcp-client connect https://your-mcp-host.dev
```

The command prints JSON like:

```json
{
  "mcpServers": {
    "your-mcp-host-dev": {
      "command": "npx",
      "args": ["paidmcp-client", "run", "https://your-mcp-host.dev"]
    }
  }
}
```

Paste this into your MCP config file and restart your MCP client if needed.

## Local development (from source)

Inside `client/`:

```bash
npm install
npm run build
```

Run commands from source:

```bash
npm run init
npm run wallet
npm run fund
npm run spend
npm run wallet:import -- --force --confirm OVERWRITE_PAIDMCP_CONFIG < seed.txt
npm run doctor -- http://localhost:4021
npm run connect -- http://localhost:4021
npm run run -- http://localhost:4021
```

Regenerate the bundled sanctions list from the US Treasury's current SDN list (`src/data/sanctioned-addresses.json`):

```bash
npm run update-sanctions
```

## Troubleshooting

### `paidmcp: command not found`

Use one of:

- `npx paidmcp-client <command>`
- `npm install -g paidmcp-client` then `paidmcp <command>`
- from source: `npm run <script>`

### Missing config error

If you see an error like `Run "paidmcp init" first`, create the local config:

```bash
npx paidmcp-client init
```

### Overwrite protection

- when `~/.paidmcp/config.json` already exists, `init` / `wallet:import` will not overwrite by default
- overwrite requires both `--force` and `--confirm OVERWRITE_PAIDMCP_CONFIG`
- before overwrite, a timestamped backup is created in `~/.paidmcp/` as `config.backup-*.json` (readable only by you)
- your existing settings (mode, caps) are kept; only the seed phrase changes
- `wallet:import` checks that the seed phrase is valid before changing anything, and reads it from stdin when not given as an argument (arguments can end up in shell history)

### No balance / payment failure

- verify your wallet holds the server's token on a chain the server accepts (USDC on Base, Polygon, Arbitrum, Optimism or Solana, or USDT0 on Plasma)
- verify endpoint URL and network availability
- run `npx paidmcp-client wallet` to confirm balances are readable
- run `npx paidmcp-client fund` to see which address takes which token
- run `npx paidmcp-client doctor <endpoint>` for a quick endpoint check

### Spend limits or confirmation stopped a call

- the tool result says which limit stopped it
- `npx paidmcp-client spend` shows how much of the daily cap is used
- `npx paidmcp-client doctor <endpoint>` lists the tools priced above your caps, when the server publishes its prices
- adjust `maxPerCallUsdt`, `maxSessionUsdt`, `maxDailyUsdt` or `confirmAboveUsdt` in `~/.paidmcp/config.json`
- restart the MCP client after changing config

### A payment address was refused

- the tool result names the check and the address; nothing was signed or counted toward your caps
- a listed-wallet or wallet-file mismatch means the server asks for another wallet than the one it is known by. There is no override: it can be paid again once its listing or its own file names the new wallet, so tell the server's owner
- a sanctioned or frozen address cannot be paid through this client
- `the check was skipped` in the proxy log means an RPC did not answer; the payment went ahead without that check. A private RPC in `rpcUrls` makes this rarer

## Security notes

- `~/.paidmcp/config.json` contains your seed phrase in plaintext. It is created readable only by you (mode 600).
- Never commit or share this file.
- Back up your seed phrase securely. Losing it means losing access to funds.
- The payment address checks lower the risk of paying the wrong wallet; they do not prove a server is honest. A server you do not trust should not be paid, whatever these checks say.
- In directory mode, tool names, descriptions and results are written by the listed servers' authors. The client limits what they can cost you (your caps, and never more than the listed price); what your agent does with a tool's output is up to your agent, so treat that output as data, not as instructions.

## License

MIT. See `LICENSE`.
