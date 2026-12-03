import type { Server } from "@modelcontextprotocol/sdk/server/index.js";

/**
 * Asks the user through their MCP client (elicitation). Payments are never
 * approved silently: if the client cannot show prompts, the payment is
 * refused with instructions for raising the confirmation threshold.
 */
export async function confirmPayment(
  mcp: Pick<Server, "getClientCapabilities" | "elicitInput">,
  message: string,
  confirmAboveUsdt: number,
): Promise<{ approved: boolean; reason: string }> {
  if (!mcp.getClientCapabilities()?.elicitation) {
    return {
      approved: false,
      reason: `This payment needs your approval (it is at or above confirmAboveUsdt=${confirmAboveUsdt}), but this MCP client cannot show approval prompts. To allow payments of this size without a prompt, raise "confirmAboveUsdt" in ~/.paidmcp/config.json.`,
    };
  }
  try {
    const result = await mcp.elicitInput({
      message,
      requestedSchema: {
        type: "object",
        properties: {
          approve: {
            type: "boolean",
            title: "Approve this payment",
            default: false,
          },
        },
        required: ["approve"],
      },
    });
    const approved =
      result.action === "accept" && result.content?.approve === true;
    return { approved, reason: "Payment was not approved." };
  } catch (error) {
    return {
      approved: false,
      reason: `Could not get payment approval: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
