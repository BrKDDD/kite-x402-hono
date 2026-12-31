import { expect, test } from "bun:test";
import { checkPaymentChallenge } from "../src/index.js";
import { PAY_TO } from "./helpers.js";

const policy = {
  url: "https://gateway.example/v1/echo",
  expectedNetwork: "testnet",
  expectedAmount: "1000000000000000",
  expectedPayTo: PAY_TO,
};

async function rejectionFor(
  url: string,
  extra: Record<string, unknown> = {},
): Promise<{ message: string; calls: number }> {
  let calls = 0;
  let message = "";
  try {
    await checkPaymentChallenge({ ...policy, ...extra, url }, async () => {
      calls++;
      return new Response(null, { status: 402 });
    });
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  return { message, calls };
}

test.each([
  "https://gateway.example/v1/echo#",
  "https://gateway.example/v1/echo#fragment",
  "http://127.0.0.1:8080/v1/echo#",
])("rejects URL fragment delimiter %s before fetching", async (url) => {
  const { message, calls } = await rejectionFor(url);
  expect(message).toContain("without credentials or fragment");
  expect(calls).toBe(0);
});

test("rejects an empty POST fragment before reading or sending the body", async () => {
  const { message, calls } = await rejectionFor(
    "https://gateway.example/v1/echo#",
    { method: "POST", jsonBody: "{}" },
  );
  expect(message).toContain("without credentials or fragment");
  expect(calls).toBe(0);
});

test("queries remain valid challenge targets", async () => {
  let fetched = "";
  const report = await checkPaymentChallenge(
    { ...policy, url: "https://gateway.example/v1/echo?tier=pro" },
    async (url) => {
      fetched = url;
      return new Response(null, { status: 402 });
    },
  );
  expect(report.code).toBe("missing_header");
  expect(fetched).toBe("https://gateway.example/v1/echo?tier=pro");
});

test("an encoded number sign in the path is not a fragment", async () => {
  let fetched = "";
  const report = await checkPaymentChallenge(
    { ...policy, url: "https://gateway.example/v1/a%23b" },
    async (url) => {
      fetched = url;
      return new Response(null, { status: 402 });
    },
  );
  expect(report.code).toBe("missing_header");
  expect(fetched).toBe("https://gateway.example/v1/a%23b");
});

test.each([
  "https:gateway.example/v1/echo",
  "https:/gateway.example/v1/echo",
  "https:///gateway.example/v1/echo",
  "https://\\gateway.example/v1/echo",
  "https://gate\nway.example/v1/echo",
  "http:/localhost/v1/echo",
])("rejects malformed authority %j before sending a POST", async (url) => {
  const { message, calls } = await rejectionFor(url, {
    method: "POST",
    jsonBody: "{}",
  });
  expect(calls).toBe(0);
  expect(message).toContain("valid HTTP(S)");
});

test("preserves encoded separators in explicit challenge URLs", async () => {
  const url = "https://gateway.example/v1/a%2Fb?next=%2F%2Ftest";
  const seen: string[] = [];
  await checkPaymentChallenge({ ...policy, url }, async (target) => {
    seen.push(target);
    return new Response(null, { status: 402 });
  });
  expect(seen).toEqual([url]);
});

test.each([
  "https://gateway.example\\v1/echo",
  "https://gateway.example/v1\\echo?format=json",
  "http://localhost:8080/v1/a\\..\\echo",
])("rejects a backslash that would rewrite the POST route %j", async (url) => {
  const { message, calls } = await rejectionFor(url, {
    method: "POST",
    jsonBody: "{}",
  });
  expect(calls).toBe(0);
  expect(message).toContain("valid HTTP(S)");
});

test("encoded path backslashes and query data preserve the requested route", async () => {
  const url = "https://gateway.example/v1/a%5Cb?pattern=a\\b";
  const seen: string[] = [];
  await checkPaymentChallenge({ ...policy, url }, async (target) => {
    seen.push(target);
    return new Response(null, { status: 402 });
  });
  expect(seen).toEqual([url]);
});
