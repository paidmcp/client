import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { SingleServerChecks } from "../directory/listed-server.js";
import { normalizeEndpoint } from "../endpoint.js";
import { createPaymentClient } from "../payments/client.js";
import { confirmPayment } from "../payments/confirm.js";
import { connectUpstream } from "../proxy/upstream.js";
import { log, openWallet } from "../proxy/wallet.js";
import { version } from "../version.js";

export async function runProxy(
  endpoint: string,
  options: { directoryUrl?: string } = {},
): Promise<void> {
  const baseUrl = normalizeEndpoint(endpoint);
  const host = new URL(baseUrl).host;
  const { cfg, signers, balances, ledger, payees, guard } = await openWallet();
  const checks = new SingleServerChecks(baseUrl, {
    guard,
    log,
    directoryUrl: options.directoryUrl,
  });

  const mcp = new Server(
    { name: `paidmcp-proxy:${host}`, version },
    { capabilities: { tools: {}, resources: {}, prompts: {} } },
  );

  const paymentClient = createPaymentClient({
    accepted: cfg.accepted,
    limits: cfg,
    signers,
    balances,
    ledger,
    confirm: (message) => confirmPayment(mcp, message, cfg.confirmAboveUsdt),
    payee: host,
    payees,
    log,
    quoteCheck: checks.quoteCheck,
    payeeCheck: checks.payeeCheck,
  });

  void checks.announce();
  const upstream = await connectUpstream(baseUrl, {
    paymentClient,
    maxPerCallUsdt: cfg.maxPerCallUsdt,
    log,
  });

  mcp.setRequestHandler(ListToolsRequestSchema, async (request) => {
    return upstream.client.listTools(request.params);
  });

  mcp.setRequestHandler(CallToolRequestSchema, async (request) => {
    await balances.refresh();
    return checks.scope.run(request.params.name, () =>
      upstream.callTool(request.params),
    );
  });

  mcp.setRequestHandler(ListResourcesRequestSchema, async (request) => {
    return upstream.client.listResources(request.params);
  });

  mcp.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    return upstream.client.readResource(request.params);
  });

  mcp.setRequestHandler(ListPromptsRequestSchema, async (request) => {
    return upstream.client.listPrompts(request.params);
  });

  mcp.setRequestHandler(GetPromptRequestSchema, async (request) => {
    return upstream.client.getPrompt(request.params);
  });

  const transport = new StdioServerTransport();
  // Exit with the MCP client instead of lingering on the upstream stream.
  process.stdin.on("end", () => process.exit(0));
  await mcp.connect(transport);
}
