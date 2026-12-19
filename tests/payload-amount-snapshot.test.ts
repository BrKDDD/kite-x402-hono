import { expect, test } from "bun:test";
import { validateSettlementPayload } from "../src/middleware/payload-validator.js";

const payer = "0x0000000000000000000000000000000000000001";
function amountSequence(values: unknown[]) {
  let reads = 0;
  return {
    payload: {
      payer,
      get amount() {
        return values[Math.min(reads++, values.length - 1)];
      },
    },
    reads: () => reads,
  };
}
test("invalid first amount observations cannot be replaced by later positive values", () => {
  const observations = [NaN, 0, -1, Infinity].map((first) => {
    const fixture = amountSequence([first, 1]);
    return {
      report: validateSettlementPayload(fixture.payload),
      reads: fixture.reads(),
    };
  });
  // 所有输入先执行后断言，首个失败不会掩盖其它访问器样本。
  for (const observation of observations) {
    expect(observation).toEqual({
      report: { valid: false, errors: ["Amount must be a positive number"] },
      reads: 1,
    });
  }
});
test("a positive fractional first observation is validated without a later reread", () => {
  const fixture = amountSequence([0.5, NaN]);
  expect(validateSettlementPayload(fixture.payload)).toEqual({
    valid: true,
    errors: [],
  });
  expect(fixture.reads()).toBe(1);
});
test("a second amount getter exception cannot replace a completed observation", () => {
  let reads = 0;
  const payload = {
    payer,
    get amount() {
      if (++reads === 1) return 1;
      throw new Error("unexpected second read");
    },
  };
  expect(validateSettlementPayload(payload)).toEqual({
    valid: true,
    errors: [],
  });
  expect(reads).toBe(1);
});
test("ordinary JSON values retain number payer and body diagnostics", () => {
  for (const input of [null, undefined, [], "body", 1]) {
    expect(validateSettlementPayload(input)).toEqual({
      valid: false,
      errors: ["Request body must be a JSON object"],
    });
  }
  for (const amount of [0.001, 1, Number.MAX_VALUE]) {
    expect(validateSettlementPayload({ payer, amount })).toEqual({
      valid: true,
      errors: [],
    });
  }
  for (const amount of [
    NaN,
    Infinity,
    -Infinity,
    -1,
    0,
    "1",
    null,
    undefined,
  ]) {
    expect(validateSettlementPayload({ payer, amount })).toEqual({
      valid: false,
      errors: ["Amount must be a positive number"],
    });
  }
  expect(validateSettlementPayload({ payer: "invalid", amount: 0 })).toEqual({
    valid: false,
    errors: [
      "Payer must be a valid 20-byte EVM hex address",
      "Amount must be a positive number",
    ],
  });
});
test("payer sanitization and inherited amount accessors retain one observed value", () => {
  let payerReads = 0;
  let amountReads = 0;
  const payload = Object.create({
    get amount() {
      amountReads++;
      return 2;
    },
  });
  Object.defineProperty(payload, "payer", {
    get() {
      payerReads++;
      return ` \0${payer}\0 `;
    },
  });
  expect(validateSettlementPayload(payload)).toEqual({
    valid: true,
    errors: [],
  });
  expect({ payerReads, amountReads }).toEqual({
    payerReads: 1,
    amountReads: 1,
  });
});
test("first getter errors still propagate without suppressing caller failures", () => {
  const failure = new Error("synthetic getter failure");
  let reads = 0;
  const payload = {
    payer,
    get amount(): number {
      reads++;
      throw failure;
    },
  };
  let caught: unknown;
  try {
    validateSettlementPayload(payload);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBe(failure);
  expect(reads).toBe(1);
  let amountReads = 0;
  const payerFailure = {
    get payer(): string {
      throw failure;
    },
    get amount() {
      amountReads++;
      return 1;
    },
  };
  let payerCaught: unknown;
  try {
    validateSettlementPayload(payerFailure);
  } catch (error) {
    payerCaught = error;
  }
  expect(payerCaught).toBe(failure);
  expect(amountReads).toBe(0);
});
