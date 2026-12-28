import { expect, spyOn, test } from "bun:test";
import { runLocalAcceptance } from "../src/local-acceptance.js";

const credentialHeaders = [
  "authorization",
  "cookie",
  "payment-signature",
  "x-payment",
] as const;

function pathnameOf(input: RequestInfo | URL): string {
  return new URL(input instanceof Request ? input.url : String(input)).pathname;
}

for (const header of credentialHeaders) {
  test(`GET acceptance fails when an unpaid echo diagnostic carries ${header}`, async () => {
    const original = globalThis.fetch;
    let altered = 0;
    let status: number | undefined;
    const mock = spyOn(globalThis, "fetch").mockImplementation((async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      if (pathnameOf(input) === "/v1/echo" && altered === 0) {
        altered++;
        const headers = new Headers(init?.headers);
        headers.set(header, "SECRET-credential");
        const response = await original(input, { ...init, headers });
        status = response.status;
        return response;
      }
      return original(input, init);
    }) as typeof fetch);
    try {
      const report = await runLocalAcceptance();
      expect(altered).toBe(1);
      // The challenge itself still matches; only the observed request is wrong.
      expect(status).toBe(402);
      expect(report.checks.filter((check) => !check.ok)).toEqual([
        { name: "unpaid_challenge_matches", ok: false },
      ]);
      expect(report.ok).toBe(false);
      expect(JSON.stringify(report)).not.toContain("SECRET-credential");
      expect(report.paymentCalls).toEqual({
        verify: 0,
        upstream: 0,
        settle: 0,
      });
    } finally {
      mock.mockRestore();
    }
  });
}

test("GET acceptance fails when a later echo diagnostic carries a payment header", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  const mock = spyOn(globalThis, "fetch").mockImplementation((async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    if (pathnameOf(input) === "/v1/echo" && ++calls === 3) {
      const headers = new Headers(init?.headers);
      headers.set("x-payment", "SECRET-credential");
      return original(input, { ...init, headers });
    }
    return original(input, init);
  }) as typeof fetch);
  try {
    const report = await runLocalAcceptance();
    expect(calls).toBe(3);
    expect(report.checks.filter((check) => !check.ok)).toEqual([
      { name: "wrong_recipient_rejected", ok: false },
    ]);
    expect(report.ok).toBe(false);
  } finally {
    mock.mockRestore();
  }
});

for (const path of ["/healthz", "/readyz", "/.well-known/x402"]) {
  test.each([1, 2])(
    `service diagnostic ${path} fails when probe %i sends a cookie`,
    async (phase) => {
      const original = globalThis.fetch;
      let calls = 0;
      const mock = spyOn(globalThis, "fetch").mockImplementation((async (
        input: RequestInfo | URL,
        init?: RequestInit,
      ) => {
        if (pathnameOf(input) === path && ++calls === phase) {
          const headers = new Headers(init?.headers);
          headers.set("cookie", "session=SECRET-credential");
          return original(input, { ...init, headers });
        }
        return original(input, init);
      }) as typeof fetch);
      try {
        const report = await runLocalAcceptance();
        expect(calls).toBe(2);
        expect(report.checks.filter((check) => !check.ok)).toEqual([
          {
            name: phase === 1 ? `service:${path}` : "wrong_network_rejected",
            ok: false,
          },
        ]);
        expect(report.ok).toBe(false);
        expect(JSON.stringify(report)).not.toContain("SECRET-credential");
      } finally {
        mock.mockRestore();
      }
    },
  );
}

test("local acceptance still passes when GET diagnostics carry no credentials", async () => {
  const report = await runLocalAcceptance();
  expect(report.ok).toBe(true);
  expect(report.checks).toHaveLength(13);
});
