import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  describeReason,
  reasonFromHttp,
  reasonFromObject,
  rejectionMessage,
} from "../src/payments/rejection.js";

const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64");

describe("reasonFromHttp", () => {
  test("reads the error in the PAYMENT-REQUIRED header first", () => {
    const headers = new Headers({
      "payment-required": encode({
        x402Version: 2,
        error: "invalid_exact_evm_insufficient_balance",
        accepts: [{}],
      }),
    });
    assert.equal(
      reasonFromHttp(headers, '{"error":"other"}'),
      "invalid_exact_evm_insufficient_balance",
    );
  });

  test("falls back to the JSON body", () => {
    assert.equal(
      reasonFromHttp(
        new Headers(),
        '{"error":"invalid_exact_evm_insufficient_balance"}',
      ),
      "invalid_exact_evm_insufficient_balance",
    );
  });

  test("a generic 'payment required' is no reason; a specific field wins", () => {
    const headers = new Headers({
      "payment-required": encode({ x402Version: 2, error: "Payment required" }),
    });
    assert.equal(reasonFromHttp(headers, "not json"), null);
    assert.equal(
      reasonFromObject({
        error: "PAYMENT-SIGNATURE header is required",
        reason: "ERC20: transfer amount exceeds balance",
      }),
      "ERC20: transfer amount exceeds balance",
    );
    assert.equal(
      reasonFromObject({
        error: "Payment required",
        facilitatorVerify: {
          invalidReason: "invalid_exact_evm_payload_signature",
        },
      }),
      "invalid_exact_evm_payload_signature",
    );
  });

  test("a broken header is ignored", () => {
    assert.equal(
      reasonFromHttp(new Headers({ "payment-required": "%%%" }), "{}"),
      null,
    );
  });
});

describe("describeReason", () => {
  test("known x402 codes get plain words and keep the code", () => {
    assert.equal(
      describeReason("invalid_exact_evm_insufficient_balance"),
      "the wallet does not hold enough funds for this payment (invalid_exact_evm_insufficient_balance)",
    );
    assert.match(
      describeReason(
        "Payment verification failed: invalid_exact_svm_transaction_simulation_failed",
      ),
      /^the Solana transfer failed in simulation, most often because the wallet holds too little USDC on Solana \(Payment/,
    );
    assert.match(
      describeReason("invalid_exact_evm_payload_signature"),
      /^the payment signature is invalid/,
    );
    assert.match(
      describeReason("invalid_exact_evm_payload_authorization_valid_before"),
      /^the payment authorization is outside its valid time window/,
    );
  });

  test("unknown reasons pass through, cut to a readable length", () => {
    assert.equal(describeReason("pay to the moon"), "pay to the moon");
    assert.ok(describeReason("x".repeat(1000)).length < 310);
  });
});

test("rejectionMessage says whether a reason was given", () => {
  assert.match(rejectionMessage('"t"', null), /without saying why/);
  assert.match(rejectionMessage('"t"', "nope"), /for "t": nope\. No further/);
});
