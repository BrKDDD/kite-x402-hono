import { expect, test } from "bun:test";
import { checkPaymentChallenge, KITE_NETWORKS } from "../src/index.js";
import { PAY_TO } from "./helpers.js";

const options = {
  url: "https://gateway.example/v1/echo",
  expectedNetwork: "testnet",
  expectedAmount: "1000000000000000",
  expectedPayTo: PAY_TO,
};

const challengeHeaders = () =>
  new Headers({
    "payment-required": Buffer.from(
      JSON.stringify({
        x402Version: 2,
        accepts: [
          {
            scheme: "exact",
            network: KITE_NETWORKS.testnet.network,
            asset: KITE_NETWORKS.testnet.asset,
            amount: options.expectedAmount,
            payTo: PAY_TO,
            maxTimeoutSeconds: 60,
          },
        ],
      }),
    ).toString("base64"),
  });

function responseWithStatus(getStatus: () => number): Response {
  return {
    get status() {
      return getStatus();
    },
    headers: challengeHeaders(),
    body: null,
  } as unknown as Response;
}

test("challenge classification and report observe a custom response status once", async () => {
  let reads = 0;
  const report = await checkPaymentChallenge(options, async () =>
    responseWithStatus(() => {
      reads++;
      return 402;
    }),
  );
  expect(reads).toBe(1);
  expect(report.ok).toBe(true);
  expect(report.code).toBe("ok");
  expect(report.status).toBe(402);
  expect(report.matchedIndex).toBe(0);
});

test("a status sequence cannot turn a 402 challenge into a redirect", async () => {
  const values = [402, 302, 200];
  let reads = 0;
  const report = await checkPaymentChallenge(options, async () =>
    responseWithStatus(() => values[Math.min(reads++, values.length - 1)]!),
  );
  expect(reads).toBe(1);
  expect(report.ok).toBe(true);
  expect(report.code).toBe("ok");
  expect(report.status).toBe(402);
});

test("a status accessor throwing after the first read cannot replace the observation", async () => {
  let reads = 0;
  const report = await checkPaymentChallenge(options, async () =>
    responseWithStatus(() => {
      reads++;
      if (reads === 1) return 402;
      throw new Error("SECRET status failure");
    }),
  );
  expect(reads).toBe(1);
  expect(report.ok).toBe(true);
  expect(report.status).toBe(402);
});

test("an unreadable response status is reported as a redacted invalid challenge", async () => {
  let reads = 0;
  const report = await checkPaymentChallenge(options, async () =>
    responseWithStatus(() => {
      reads++;
      throw new Error("SECRET status failure");
    }),
  );
  expect(reads).toBe(1);
  expect(report.ok).toBe(false);
  expect(report.code).toBe("invalid_challenge");
  expect(report.status).toBeUndefined();
  expect(JSON.stringify(report)).not.toContain("SECRET");
});
