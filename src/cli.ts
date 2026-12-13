#!/usr/bin/env node
import { Command } from "commander";
import { runCall } from "./commands/call.js";
import { printConnectSnippet } from "./commands/connect.js";
import { runDirectory } from "./commands/directory.js";
import { runDoctor } from "./commands/doctor.js";
import { showFunding } from "./commands/fund.js";
import { importWallet, init } from "./commands/init.js";
import { runProxy } from "./commands/run.js";
import { showSpend } from "./commands/spend.js";
import { version } from "./version.js";
import { showWallet } from "./commands/wallet.js";

const program = new Command();
program
  .name("paidmcp")
  .description("Local proxy for paid MCP servers")
  .version(version);

program
  .command("init")
  .option("--force", "Overwrite existing config (requires --confirm)")
  .option("--confirm <text>", "Explicit confirmation text for overwrite")
  .description("Generate wallet and local config")
  .action(async (options) => init(Boolean(options.force), options.confirm));
program
  .command("wallet")
  .description("Show wallet information")
  .action(async () => showWallet());
program
  .command("fund")
  .description("Show where to send funds and where to get free test USDC")
  .action(async () => showFunding());
program
  .command("spend")
  .description("Show what was spent today and on recent days")
  .action(() => showSpend());
program
  .command("wallet:import [seedPhrase]")
  .option("--force", "Overwrite existing config (requires --confirm)")
  .option("--confirm <text>", "Explicit confirmation text for overwrite")
  .description(
    "Import an existing seed phrase (read from stdin when not given, which keeps it out of shell history)",
  )
  .action(async (seedPhrase: string | undefined, options) => {
    if (seedPhrase) {
      console.error(
        "Warning: a seed phrase passed as an argument can end up in shell history and process lists. Prefer: paidmcp wallet:import < seed.txt",
      );
    }
    const phrase = seedPhrase ?? (await readSeedFromStdin());
    await importWallet(phrase, Boolean(options.force), options.confirm);
  });
program
  .command("connect [endpoint]")
  .description(
    "Print the MCP client config for one server, or for the whole directory when no endpoint is given",
  )
  .action((endpoint) => {
    printConnectSnippet(endpoint);
  });
program
  .command("run <endpoint>")
  .description("Run stdio MCP proxy")
  .option(
    "--directory-url <url>",
    "Look the server up in another directory.json (https only)",
  )
  .action(async (endpoint, options) => {
    await runProxy(endpoint, { directoryUrl: options.directoryUrl });
  });
program
  .command("directory")
  .option(
    "--url <url>",
    "Read another directory.json with the same format (https only)",
  )
  .description(
    "Run one stdio MCP server that finds and pays any server listed on paidmcp.dev",
  )
  .action(async (options) => {
    await runDirectory({ url: options.url });
  });
program
  .command("call <endpoint> [tool] [arguments]")
  .description(
    "List a server's tools, or call one from the terminal and pay for it inside your caps",
  )
  .option(
    "--directory-url <url>",
    "Look the server up in another directory.json (https only)",
  )
  .action(async (endpoint, tool, toolArguments, options) => {
    const code = await runCall(endpoint, tool, toolArguments, {
      directoryUrl: options.directoryUrl,
    }).catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      return 1;
    });
    // Exit explicitly, once stdout is flushed: the server's event stream
    // can keep the process open.
    process.stdout.write("", () => process.exit(code));
  });
program
  .command("doctor [endpoint]")
  .description(
    "Check the config and an endpoint, and compare its prices with your caps",
  )
  .action(async (endpoint) => runDoctor(endpoint));

await program.parseAsync();

async function readSeedFromStdin(): Promise<string> {
  if (process.stdin.isTTY) {
    console.error("Enter your seed phrase, then press Enter and Ctrl-D:");
  }
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  return input;
}
