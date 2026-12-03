/**
 * Explains why a server refused a payment, from its x402 answer.
 *
 * A refused payment comes back as a new payment request. The reason is in
 * its `error` field: in the base64 PAYMENT-REQUIRED header (x402 v2 HTTP),
 * in the JSON body (x402 v1, or a server's own error object), or in the
 * PaymentRequired of a tool result (x402 MCP transport).
 */

// Errors that only say "pay first" and give no reason for a refusal.
const GENERIC =
  /^(payment required|payment-signature header is required|x-payment header is required)\b/i;

const KNOWN: Array<[RegExp, string]> = [
  [
    /insufficient[_ ](balance|funds)|exceeds balance/i,
    "the wallet does not hold enough funds for this payment",
  ],
  [
    /expired|valid_?before|valid_?after|too (late|early)/i,
    "the payment authorization is outside its valid time window",
  ],
  [
    /svm_transaction_simulation_failed/i,
    "the Solana transfer failed in simulation, most often because the wallet holds too little USDC on Solana",
  ],
  [/nonce|already used|replay/i, "this payment authorization was already used"],
  [/signature/i, "the payment signature is invalid"],
];

const MAX_REASON = 300;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function specific(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || GENERIC.test(text)) return null;
  return text;
}

/** The reason given in a parsed PaymentRequired or error object, if any. */
export function reasonFromObject(value: unknown): string | null {
  if (!isObject(value)) return null;
  const verify = isObject(value.facilitatorVerify)
    ? value.facilitatorVerify
    : {};
  return (
    specific(value.error) ??
    specific(value.reason) ??
    specific(value.invalidReason) ??
    specific(verify.invalidReason) ??
    specific(value.errorReason) ??
    null
  );
}

function decodeHeader(value: string | null): unknown {
  if (!value) return null;
  try {
    return JSON.parse(Buffer.from(value, "base64").toString("utf8"));
  } catch {
    return null;
  }
}

/** The reason in an HTTP 402 answer to a payment: header first, then body. */
export function reasonFromHttp(headers: Headers, body: string): string | null {
  const fromHeader = reasonFromObject(
    decodeHeader(headers.get("payment-required")),
  );
  if (fromHeader) return fromHeader;
  try {
    return reasonFromObject(JSON.parse(body));
  } catch {
    return null;
  }
}

/** Plain words for a reason, keeping the server's own text for reference. */
export function describeReason(reason: string): string {
  const raw =
    reason.length > MAX_REASON ? `${reason.slice(0, MAX_REASON)}…` : reason;
  const known = KNOWN.find(([pattern]) => pattern.test(reason));
  return known ? `${known[1]} (${raw})` : raw;
}

/** The message shown when the server refused a payment that was sent. */
export function rejectionMessage(what: string, reason: string | null): string {
  return reason
    ? `The server rejected the payment for ${what}: ${describeReason(reason)}. No further payment was attempted.`
    : `The server rejected the payment for ${what} without saying why. No further payment was attempted.`;
}
