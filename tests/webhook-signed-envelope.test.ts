import { createHmac } from "node:crypto";
import { expect, test } from "bun:test";
import {
  WebhookDispatcher,
  type WebhookEventPayload,
} from "../src/webhook-dispatcher.js";

const secret = "local-fixture-".repeat(3);
const endpoint = { url: "https://merchant.invalid/webhook", secret };

function ordinary(): WebhookEventPayload {
  return {
    id: "caller-id",
    eventType: "payment.verified",
    timestamp: 1,
    data: {},
  };
}

function capture(status = 204) {
  let calls = 0;
  let sent: { headers: Headers; body: string } | undefined;
  const fetchFn = (async (input, init) => {
    calls++;
    // 只构造本地Request，按真实HTTP头规则规范化；不调用网络。
    const request = new Request(input, init);
    sent = { headers: request.headers, body: await request.text() };
    return new Response(null, { status });
  }) as typeof fetch;
  return { fetchFn, calls: () => calls, sent: () => sent! };
}

function assertSignedEnvelope(sent: { headers: Headers; body: string }) {
  const envelope = JSON.parse(sent.body);
  expect(sent.headers.get("X-Kite-Event-Id")).toBe(envelope.id);
  expect(sent.headers.get("X-Kite-Event-Type")).toBe(envelope.eventType);
  // 独立计算原始正文的MAC，避免用被测signPayload自证签名正确。
  expect(sent.headers.get("X-Kite-Signature")).toBe(
    createHmac("sha256", secret).update(sent.body).digest("hex"),
  );
}

test("routing headers describe the actual serialized signed envelope", async () => {
  const event = {
    ...ordinary(),
    toJSON: () => ({
      data: { note: "local fixture with escaped \\ bytes" },
      timestamp: 1,
      eventType: "payment.settled",
      id: "serialized-id",
    }),
  };
  const observed = capture();
  const result = await WebhookDispatcher.dispatch(
    endpoint,
    event,
    observed.fetchFn,
  );
  expect(result).toEqual({ success: true, status: 204 });
  expect(observed.calls()).toBe(1);
  assertSignedEnvelope(observed.sent());
});

test("stateful event getters are not reread for routing after serialization", async () => {
  let idReads = 0;
  let typeReads = 0;
  const event = {
    get id() {
      return ++idReads === 1 ? "serialized-id" : "later-id";
    },
    get eventType(): WebhookEventPayload["eventType"] {
      return ++typeReads === 1 ? "payment.settled" : "payment.failed";
    },
    timestamp: 1,
    data: {},
  };
  const observed = capture();
  expect(
    (await WebhookDispatcher.dispatch(endpoint, event, observed.fetchFn))
      .success,
  ).toBe(true);
  assertSignedEnvelope(observed.sent());
  expect({ idReads, typeReads }).toEqual({ idReads: 1, typeReads: 1 });
});

test("signing side effects cannot change the already serialized routing metadata", async () => {
  const event = ordinary();
  const mutatingEndpoint = {
    url: endpoint.url,
    get secret() {
      event.id = "changed-after-serialization";
      event.eventType = "payment.failed";
      return secret;
    },
  };
  const observed = capture();
  expect(
    (
      await WebhookDispatcher.dispatch(
        mutatingEndpoint,
        event,
        observed.fetchFn,
      )
    ).success,
  ).toBe(true);
  assertSignedEnvelope(observed.sent());
});

test("malformed serialized envelopes fail before signing or delivering", async () => {
  const base = ordinary();
  const malformed = [
    null,
    [],
    "not an envelope",
    { data: {} },
    { ...base, id: 1 },
    { ...base, eventType: "payment.unknown" },
    { ...base, eventType: 1 },
  ];
  for (const value of malformed) {
    let secretReads = 0;
    const observed = capture();
    const config = {
      url: endpoint.url,
      get secret() {
        secretReads++;
        return secret;
      },
    };
    const event = { ...base, toJSON: () => value };
    const result = await WebhookDispatcher.dispatch(
      config,
      event,
      observed.fetchFn,
    );
    expect(result).toEqual({
      success: false,
      error: "Invalid webhook event envelope",
    });
    expect(observed.calls()).toBe(0);
    expect(secretReads).toBe(0);
  }
});

test("event ids that HTTP headers alter or reject are not delivered", async () => {
  for (const id of [
    "",
    " trimmed ",
    "\ttrimmed\t",
    "line\nbreak",
    "zero\0byte",
    "unsupported-\u4e2d",
  ]) {
    const observed = capture();
    const event = { ...ordinary(), toJSON: () => ({ ...ordinary(), id }) };
    const result = await WebhookDispatcher.dispatch(
      endpoint,
      event,
      observed.fetchFn,
    );
    expect(result).toEqual({
      success: false,
      error: "Invalid webhook event envelope",
    });
    expect(observed.calls()).toBe(0);
  }
});

test("ordinary lifecycle events keep one signed POST delivery each", async () => {
  for (const eventType of [
    "payment.verified",
    "payment.settled",
    "payment.failed",
  ] as const) {
    const event = { ...ordinary(), eventType };
    const observed = capture();
    expect(
      await WebhookDispatcher.dispatch(endpoint, event, observed.fetchFn),
    ).toEqual({ success: true, status: 204 });
    expect(observed.calls()).toBe(1);
    expect(observed.sent().body).toBe(JSON.stringify(event));
    assertSignedEnvelope(observed.sent());
  }
});

test("an HTTP failure stays structured without retrying the delivery", async () => {
  const observed = capture(503);
  expect(
    await WebhookDispatcher.dispatch(endpoint, ordinary(), observed.fetchFn),
  ).toEqual({ success: false, status: 503 });
  expect(observed.calls()).toBe(1);
  assertSignedEnvelope(observed.sent());
});
