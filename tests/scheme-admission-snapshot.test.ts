import { expect, test } from "bun:test";
import { Hono } from "hono";
import {
  createSchemeValidator,
  type RoutePaymentPolicy,
  type VerifiedPaymentMetadata,
} from "../src/middleware/scheme-validator.js";

const policy = (): RoutePaymentPolicy => ({
  acceptedSchemes: ["exact"],
  minAmountUsd: 1,
  facilitatorRequired: true,
});
const payment = (amountUsd = 2): VerifiedPaymentMetadata => ({
  scheme: "exact",
  amountUsd,
  facilitatorVerified: true,
});
function appFor(
  input: RoutePaymentPolicy,
  resolve?: () =>
    | VerifiedPaymentMetadata
    | undefined
    | Promise<VerifiedPaymentMetadata | undefined>,
) {
  const app = new Hono();
  app.use("*", createSchemeValidator(input, resolve));
  app.get("/", (c) => c.text("admitted"));
  return app;
}

test("installed minimum uses the single validated policy observation", async () => {
  // 后续访问器值不能替换已经校验的门槛；先执行全部样本，再断言观察结果。
  const results = [];
  for (const later of [NaN, 0]) {
    let reads = 0;
    const input = {
      ...policy(),
      get minAmountUsd() {
        return ++reads <= 2 ? 1 : later;
      },
    };
    const response = await appFor(input, () => payment(0.5)).request("/");
    results.push({ status: response.status, reads });
  }
  expect(results).toEqual([
    { status: 402, reads: 1 },
    { status: 402, reads: 1 },
  ]);
});

test("installed schemes use the single policy array observation", async () => {
  let reads = 0;
  const input = {
    ...policy(),
    get acceptedSchemes() {
      return ++reads === 1 ? ["exact"] : ["other"];
    },
  };
  const response = await appFor(input, () => ({
    ...payment(),
    scheme: "other",
  })).request("/");
  expect(response.status).toBe(402);
  expect(reads).toBe(1);
});

test("trusted resolver amount is compared with the minimum from one observation", async () => {
  const results = [];
  for (const later of [NaN, 2, Infinity]) {
    let reads = 0;
    const metadata = {
      ...payment(),
      get amountUsd() {
        return ++reads === 1 ? 0.5 : later;
      },
    };
    const response = await appFor(policy(), () => metadata).request("/");
    results.push({ status: response.status, reads });
  }
  expect(results).toEqual(
    Array.from({ length: 3 }, () => ({ status: 402, reads: 1 })),
  );
});

test("a valid first amount is not rejected by a later observation", async () => {
  let reads = 0;
  const metadata = {
    ...payment(),
    get amountUsd() {
      return ++reads === 1 ? 2 : 0;
    },
  };
  const response = await appFor(policy(), () => metadata).request("/");
  expect(response.status).toBe(200);
  expect(await response.text()).toBe("admitted");
  expect(reads).toBe(1);
});

test("ordinary missing scheme amount and verification outcomes retain their response", async () => {
  const cases: [VerifiedPaymentMetadata | undefined, boolean, number][] = [
    [undefined, true, 402],
    [{ ...payment(), scheme: "other" }, true, 402],
    [payment(NaN), true, 402],
    [payment(Infinity), true, 402],
    [payment(-1), true, 402],
    [payment(0.5), true, 402],
    [payment(1), true, 200],
    [{ ...payment(), facilitatorVerified: false }, true, 402],
    [
      { ...payment(), facilitatorVerified: "true" as unknown as boolean },
      true,
      402,
    ],
    [{ ...payment(), facilitatorVerified: false }, false, 200],
  ];
  for (const [metadata, required, status] of cases) {
    const response = await appFor(
      { ...policy(), facilitatorRequired: required },
      () => metadata,
    ).request("/");
    expect(response.status).toBe(status);
    if (status === 402) {
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({
        error: "payment_policy_not_satisfied",
      });
    } else expect(await response.text()).toBe("admitted");
  }
  expect((await appFor(policy()).request("/")).status).toBe(402);
});

test("invalid initial policy values keep their fixed validation error", () => {
  for (const minAmountUsd of [NaN, Infinity, -1]) {
    expect(() => createSchemeValidator({ ...policy(), minAmountUsd })).toThrow(
      "Invalid payment policy",
    );
  }
  expect(() =>
    createSchemeValidator({ ...policy(), acceptedSchemes: [] }),
  ).toThrow("Invalid payment policy");
});

test("external policy mutation during async resolution cannot relax installed admission", async () => {
  const input = policy();
  const response = await appFor(input, async () => {
    await Promise.resolve();
    input.minAmountUsd = NaN;
    input.acceptedSchemes.push("other");
    input.facilitatorRequired = false;
    return { ...payment(), scheme: "other", facilitatorVerified: false };
  }).request("/");
  expect(response.status).toBe(402);
  // 调用方仍拥有原配置；新策略需要创建新中间件，不能反向改变已安装路由。
  expect(input.acceptedSchemes).toEqual(["exact", "other"]);
  expect(input.facilitatorRequired).toBe(false);
});

test("rejected schemes preserve lazy metadata reads and first getter errors propagate", async () => {
  const failure = new Error("synthetic metadata getter failure");
  let amountReads = 0;
  let verificationReads = 0;
  const metadata = {
    scheme: "other",
    get amountUsd(): number {
      amountReads++;
      throw failure;
    },
    get facilitatorVerified(): boolean {
      verificationReads++;
      throw failure;
    },
  };
  const rejected = await appFor(policy(), () => metadata).request("/");
  expect(rejected.status).toBe(402);
  expect({ amountReads, verificationReads }).toEqual({
    amountReads: 0,
    verificationReads: 0,
  });
  metadata.scheme = "exact";
  const app = appFor(policy(), () => metadata);
  let caught: unknown;
  app.onError((error, c) => {
    caught = error;
    return c.text("observed failure", 500);
  });
  const response = await app.request("/");
  expect(response.status).toBe(500);
  expect(caught).toBe(failure);
  expect({ amountReads, verificationReads }).toEqual({
    amountReads: 1,
    verificationReads: 0,
  });
});
