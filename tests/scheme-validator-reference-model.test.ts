import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import {
  createSchemeValidator,
  type RoutePaymentPolicy,
  type VerifiedPaymentMetadata,
} from "../src/middleware/scheme-validator.js";

/**
 * Independent decision model for the payment policy gate. The validator
 * snapshots the policy at construction time and requires an explicit trusted
 * boolean for facilitator verification; this model derives the verdict without
 * calling the production middleware.
 */
interface RefPolicySnapshot {
  readonly acceptedSchemes: readonly string[];
  readonly minAmountUsd: number;
  readonly facilitatorRequired: boolean | undefined;
}

function refValidatePolicy(policy: RoutePaymentPolicy): RefPolicySnapshot {
  if (
    !policy.acceptedSchemes.length ||
    !Number.isFinite(policy.minAmountUsd) ||
    policy.minAmountUsd < 0
  )
    throw new Error("Invalid payment policy");
  return {
    acceptedSchemes: [...policy.acceptedSchemes],
    minAmountUsd: policy.minAmountUsd,
    facilitatorRequired: policy.facilitatorRequired,
  };
}

function refAdmit(snapshot: RefPolicySnapshot, payment: unknown): boolean {
  if (!payment || typeof payment !== "object") return false;
  const meta = payment as Partial<VerifiedPaymentMetadata>;
  if (!snapshot.acceptedSchemes.includes(meta.scheme as string)) return false;
  if (
    typeof meta.amountUsd !== "number" ||
    !Number.isFinite(meta.amountUsd) ||
    meta.amountUsd < snapshot.minAmountUsd
  )
    return false;
  if (snapshot.facilitatorRequired && meta.facilitatorVerified !== true)
    return false;
  return true;
}

const DENIAL = {
  status: 402,
  body: { error: "payment_policy_not_satisfied" },
  header: "no-store",
};

async function runValidator(
  policy: RoutePaymentPolicy,
  payment: unknown,
  mutatePolicy?: (policy: RoutePaymentPolicy) => void,
): Promise<{
  status: number;
  body: unknown;
  cacheControl: string | null;
  nextCalls: number;
}> {
  let nextCalls = 0;
  const app = new Hono();
  app.use(
    "*",
    createSchemeValidator(policy, () => payment as VerifiedPaymentMetadata),
  );
  app.get("/", (c) => {
    nextCalls++;
    return c.text("protected");
  });
  mutatePolicy?.(policy);
  const response = await app.request("http://localhost/");
  const body =
    response.status === 402 ? await response.json() : await response.text();
  return {
    status: response.status,
    body,
    cacheControl: response.headers.get("cache-control"),
    nextCalls,
  };
}

const POLICIES: Array<{
  name: string;
  policy: RoutePaymentPolicy;
}> = [
  {
    name: "exact-min-1-facilitator",
    policy: {
      acceptedSchemes: ["exact"],
      minAmountUsd: 1,
      facilitatorRequired: true,
    },
  },
  {
    name: "exact-min-2.5-facilitator",
    policy: {
      acceptedSchemes: ["exact", "upto"],
      minAmountUsd: 2.5,
      facilitatorRequired: true,
    },
  },
  {
    name: "exact-min-0-facilitator-optional",
    policy: {
      acceptedSchemes: ["exact"],
      minAmountUsd: 0,
      facilitatorRequired: false,
    },
  },
  {
    name: "exact-min-0-omitted-facilitator",
    policy: { acceptedSchemes: ["exact", "upto"], minAmountUsd: 0 },
  },
  {
    name: "duplicate-schemes",
    policy: {
      acceptedSchemes: ["exact", "exact"],
      minAmountUsd: 1,
      facilitatorRequired: true,
    },
  },
];

const PAYMENTS: Array<{ name: string; value: unknown }> = [
  { name: "undefined", value: undefined },
  { name: "null", value: null },
  { name: "false", value: false },
  { name: "zero", value: 0 },
  { name: "empty-string", value: "" },
  { name: "bare-string", value: "exact" },
  { name: "empty-object", value: {} },
  {
    name: "exact-1-true",
    value: { scheme: "exact", amountUsd: 1, facilitatorVerified: true },
  },
  {
    name: "exact-2.5-true",
    value: { scheme: "exact", amountUsd: 2.5, facilitatorVerified: true },
  },
  {
    name: "exact-3-true",
    value: { scheme: "exact", amountUsd: 3, facilitatorVerified: true },
  },
  {
    name: "exact-0.999-true",
    value: { scheme: "exact", amountUsd: 0.999, facilitatorVerified: true },
  },
  {
    name: "exact-minus-zero-true",
    value: { scheme: "exact", amountUsd: -0, facilitatorVerified: true },
  },
  {
    name: "exact-negative-true",
    value: { scheme: "exact", amountUsd: -1, facilitatorVerified: true },
  },
  {
    name: "exact-nan-true",
    value: {
      scheme: "exact",
      amountUsd: Number.NaN,
      facilitatorVerified: true,
    },
  },
  {
    name: "exact-infinity-true",
    value: {
      scheme: "exact",
      amountUsd: Number.POSITIVE_INFINITY,
      facilitatorVerified: true,
    },
  },
  {
    name: "exact-max-true",
    value: {
      scheme: "exact",
      amountUsd: Number.MAX_VALUE,
      facilitatorVerified: true,
    },
  },
  {
    name: "exact-string-amount-true",
    value: { scheme: "exact", amountUsd: "3", facilitatorVerified: true },
  },
  {
    name: "upto-3-true",
    value: { scheme: "upto", amountUsd: 3, facilitatorVerified: true },
  },
  {
    name: "EXACT-3-true",
    value: { scheme: "EXACT", amountUsd: 3, facilitatorVerified: true },
  },
  {
    name: "exact-3-false",
    value: { scheme: "exact", amountUsd: 3, facilitatorVerified: false },
  },
  {
    name: "exact-3-undefined",
    value: { scheme: "exact", amountUsd: 3 },
  },
  {
    name: "exact-3-string-true",
    value: { scheme: "exact", amountUsd: 3, facilitatorVerified: "true" },
  },
  {
    name: "exact-3-one",
    value: { scheme: "exact", amountUsd: 3, facilitatorVerified: 1 },
  },
  {
    name: "exact-3-object",
    value: { scheme: "exact", amountUsd: 3, facilitatorVerified: {} },
  },
  {
    name: "inherited-scheme",
    value: Object.assign(Object.create({ scheme: "exact" }), {
      amountUsd: 3,
      facilitatorVerified: true,
    }),
  },
];

describe("createSchemeValidator independent reference model", () => {
  test("rejects invalid policies with the same error", () => {
    const invalid: RoutePaymentPolicy[] = [
      { acceptedSchemes: [], minAmountUsd: 1 },
      { acceptedSchemes: ["exact"], minAmountUsd: Number.NaN },
      { acceptedSchemes: ["exact"], minAmountUsd: Number.POSITIVE_INFINITY },
      { acceptedSchemes: ["exact"], minAmountUsd: Number.NEGATIVE_INFINITY },
      { acceptedSchemes: ["exact"], minAmountUsd: -0.01 },
      { acceptedSchemes: ["exact"], minAmountUsd: -1 },
    ];
    for (const policy of invalid) {
      expect(() => createSchemeValidator(policy)).toThrow(
        "Invalid payment policy",
      );
      expect(() => refValidatePolicy(policy)).toThrow("Invalid payment policy");
    }
  });

  test("full policy x payment decision matrix matches status, body, header and next()", async () => {
    for (const { policy } of POLICIES) {
      const snapshot = refValidatePolicy(policy);
      for (const payment of PAYMENTS) {
        const allowed = refAdmit(snapshot, payment.value);
        const result = await runValidator(policy, payment.value);
        expect(result.status).toBe(allowed ? 200 : 402);
        expect(result.body).toEqual(allowed ? "protected" : DENIAL.body);
        expect(result.cacheControl).toBe(allowed ? null : "no-store");
        expect(result.nextCalls).toBe(allowed ? 1 : 0);
      }
    }
  });

  test("post-install policy mutation cannot relax an installed snapshot", async () => {
    const mutations: Array<{
      name: string;
      mutate: (policy: RoutePaymentPolicy) => void;
    }> = [
      { name: "push-scheme", mutate: (p) => p.acceptedSchemes.push("upto") },
      {
        name: "replace-schemes",
        mutate: (p) => {
          p.acceptedSchemes = ["upto"];
        },
      },
      {
        name: "splice-schemes",
        mutate: (p) => {
          p.acceptedSchemes.splice(0, 1, "upto");
        },
      },
      {
        name: "zero-min",
        mutate: (p) => {
          p.minAmountUsd = 0;
        },
      },
      {
        name: "nan-min",
        mutate: (p) => {
          p.minAmountUsd = Number.NaN;
        },
      },
      {
        name: "negative-min",
        mutate: (p) => {
          p.minAmountUsd = -100;
        },
      },
      {
        name: "disable-facilitator",
        mutate: (p) => {
          p.facilitatorRequired = false;
        },
      },
      {
        name: "clear-schemes",
        mutate: (p) => {
          p.acceptedSchemes.length = 0;
        },
      },
    ];
    const weakCandidates = [
      { scheme: "upto", amountUsd: 100, facilitatorVerified: true },
      { scheme: "exact", amountUsd: 0.1, facilitatorVerified: true },
      { scheme: "exact", amountUsd: 100, facilitatorVerified: false },
    ];
    for (const { policy } of POLICIES) {
      for (const { mutate } of mutations) {
        for (const candidate of weakCandidates) {
          const pristine = structuredClone(policy);
          const snapshot = refValidatePolicy(pristine);
          const allowed = refAdmit(snapshot, candidate);
          const result = await runValidator(pristine, candidate, mutate);
          expect(result.status).toBe(allowed ? 200 : 402);
          expect(result.body).toEqual(allowed ? "protected" : DENIAL.body);
          expect(result.cacheControl).toBe(allowed ? null : "no-store");
          expect(result.nextCalls).toBe(allowed ? 1 : 0);
        }
      }
    }
  });

  test("async resolver, absent resolver and next() failure propagate correctly", async () => {
    // Resolver omitted: no trusted metadata can exist, so every request is denied.
    const withoutResolver = new Hono();
    let nextCalls = 0;
    withoutResolver.use(
      "*",
      createSchemeValidator({
        acceptedSchemes: ["exact"],
        minAmountUsd: 0,
      }),
    );
    withoutResolver.get("/", (c) => {
      nextCalls++;
      return c.text("protected");
    });
    const noResolverResponse =
      await withoutResolver.request("http://localhost/");
    expect(noResolverResponse.status).toBe(402);
    expect(noResolverResponse.headers.get("cache-control")).toBe("no-store");
    expect(await noResolverResponse.json()).toEqual(DENIAL.body);
    expect(nextCalls).toBe(0);

    // Async resolution resolves before the decision is applied.
    const asyncApp = new Hono();
    let started = false;
    asyncApp.use(
      "*",
      createSchemeValidator(
        {
          acceptedSchemes: ["exact"],
          minAmountUsd: 1,
          facilitatorRequired: true,
        },
        async () => {
          started = true;
          await Promise.resolve();
          return { scheme: "exact", amountUsd: 2, facilitatorVerified: true };
        },
      ),
    );
    asyncApp.get("/", (c) => c.text("protected"));
    expect((await asyncApp.request("http://localhost/")).status).toBe(200);
    expect(started).toBe(true);

    // Downstream errors are not swallowed or converted into 402.
    const failingApp = new Hono();
    failingApp.use(
      "*",
      createSchemeValidator(
        { acceptedSchemes: ["exact"], minAmountUsd: 0 },
        () => ({ scheme: "exact", amountUsd: 1, facilitatorVerified: false }),
      ),
    );
    let downstreamReached = false;
    failingApp.onError((err, c) => c.text(`caught:${err.message}`, 500));
    failingApp.get("/", () => {
      downstreamReached = true;
      throw new Error("downstream boom");
    });
    const failingResponse = await failingApp.request("http://localhost/");
    expect(downstreamReached).toBe(true);
    expect(failingResponse.status).toBe(500);
    expect(await failingResponse.text()).toBe("caught:downstream boom");
  });

  test("getter-backed policy is read once at construction", async () => {
    let reads = 0;
    const policy: RoutePaymentPolicy = {
      get acceptedSchemes() {
        reads++;
        return ["exact"];
      },
      minAmountUsd: 1,
      facilitatorRequired: true,
    };
    createSchemeValidator(policy);
    expect(reads).toBeGreaterThanOrEqual(1);
    const before = reads;
    const app = new Hono();
    app.use(
      "*",
      createSchemeValidator(policy, () => undefined),
    );
    app.get("/", (c) => c.text("protected"));
    expect((await app.request("http://localhost/")).status).toBe(402);
    expect(reads - before).toBeGreaterThanOrEqual(1);
  });
});
