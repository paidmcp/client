# Contributing

Thanks for your interest in improving `paidmcp-client`.

## How to contribute

1. Open an issue first for non-trivial changes.
2. Keep PRs small and focused.
3. Add or update docs when behavior changes.
4. Run local checks before opening a PR:

```bash
npm run check
npm run format:check
```

## Project layout

```text
src/
  cli.ts            command-line entry point
  config.ts         reads and validates ~/.paidmcp/config.json
  endpoint.ts       endpoint URL checks (https only, except localhost)
  money.ts          USD amounts in 6-decimal atomic units
  commands/         one file per CLI command (init, wallet, doctor, connect, run)
  chains/           supported chains and tokens, keys, balances
  payments/         payment policy, the x402 payment client, caps ledger,
                    approvals, in-band payment detection, refusal reasons,
                    payment address checks (sanctions, frozen, wallet file)
  data/             the bundled sanctions list (generated, do not edit)
scripts/
  update-sanctions.ts  regenerates src/data from the Treasury's SDN list
test/
  <module>.test.ts  unit tests, one file per module
  e2e.test.ts       the real CLI against a fake paid MCP server
  helpers/          shared fixtures and the fake chain RPC
```

Every payment goes through `src/payments/client.ts`. A change to what the client will pay belongs in `src/payments/policy.ts`, with a test.

## Pull request checklist

- Clear title and summary
- Linked issue (if applicable)
- Tests/checks pass locally
- No secrets or private endpoints committed

## Releasing (maintainers)

Releases are automatic. To ship a new version, refresh the bundled sanctions list, add its notes to `CHANGELOG.md`, bump `version` in `package.json` and merge to `main`:

```bash
npm run update-sanctions
npm version minor --no-git-tag-version
```

`update-sanctions` downloads the US Treasury's current SDN list and rewrites `src/data/sanctioned-addresses.json`; commit it when it changed. It stops with an error, and leaves the file alone, when the list cannot be downloaded or has no EVM addresses.

The `Release` workflow then runs the checks, publishes to npm with provenance, and creates the `vX.Y.Z` tag and GitHub Release on that commit. Versions with a suffix (`1.2.0-beta.1`) are published under the npm `next` tag and marked as pre-releases.

Every step skips work that is already done, so a failed release can simply be re-run. To add a missing tag or GitHub Release for an older version, run the workflow manually (Actions → Release → Run workflow) with `ref` set to that version's commit. If that commit has different `.github/workflows` files than `main`, GitHub does not let the workflow create the tag, and the run stops before publishing anything. In that case, create the tag yourself (`git tag vX.Y.Z <commit> && git push origin vX.Y.Z`), then re-run the workflow.

The workflow publishes without an npm token, through [trusted publishing](https://docs.npmjs.com/trusted-publishers). The package's settings on npmjs.com name this repository, the workflow file `release.yml` and the allowed action `npm publish`. If the file is renamed, the setting has to change with it. npm drops a new setting that has not published anything within 2 days, so add it right before a release.

## Scope

This is a solo-maintained project, so review/merge timing can vary. Thanks for the patience.
