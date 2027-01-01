/**
 * Lifecycle tests for `checkPaymentChallenge`.
 *
 * These tests pin down the observable contract around request termination:
 * - a configured `timeoutMs` deadline always settles the returned report,
 *   even when the injected `fetch` ignores the abort signal;
 * - caller cancellation hides the abort reason. A pre-cancelled request
 *   never contacts the endpoint;
 * - responses or rejections that arrive after the report has settled are
 *   discarded (and their bodies cancelled) rather than surfacing as errors;
 * - cancellation listeners registered on the caller's `AbortSignal` are
 *   always removed once the request completes, fails, or is cancelled.
 */
import { expect, test, spyOn } from "bun:test";
import { checkPaymentChallenge } from "../src/index.js";
import { PAY_TO } from "./helpers.js";
const options = {
  url: "https://gateway.example/v1/echo",
  expectedNetwork: "testnet",
  expectedAmount: "1",
  expectedPayTo: PAY_TO,
};

/** The deadline must settle the report even if `fetch` never reacts to abort. */
test("deadline completes even when injected fetch ignores abort", async () => {
  let signal: AbortSignal | undefined;
  const result = await checkPaymentChallenge(
    { ...options, timeoutMs: 10 },
    async (_url, init) => {
      signal = init.signal!;
      return new Promise<Response>(() => {});
    },
  );
  expect(result.code).toBe("timeout");
  expect(signal!.aborted).toBe(true);
});
/** A pre-aborted signal short-circuits before any network call and redacts the reason. */
test("pre-cancelled request never contacts the endpoint or exposes reason", async () => {
  const controller = new AbortController();
  controller.abort("SECRET");
  let calls = 0;
  const report = await checkPaymentChallenge(
    { ...options, signal: controller.signal },
    async () => {
      calls++;
      return new Response();
    },
  );
  expect(report.code).toBe("cancelled");
  expect(calls).toBe(0);
  expect(JSON.stringify(report)).not.toContain("SECRET");
});
/** Caller cancellation settles a pending fetch and detaches its listener exactly once. */
test("caller cancellation completes a non-cooperative fetch and removes listener", async () => {
  const controller = new AbortController();
  const remove = spyOn(controller.signal, "removeEventListener");
  let requestSignal: AbortSignal | undefined;
  const pending = checkPaymentChallenge(
    { ...options, signal: controller.signal },
    async (_url, init) => {
      requestSignal = init.signal!;
      return new Promise<Response>(() => {});
    },
  );
  controller.abort(new Error("SECRET"));
  const report = await pending;
  expect(report.code).toBe("cancelled");
  expect(requestSignal!.aborted).toBe(true);
  expect(remove).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(report)).not.toContain("SECRET");
  remove.mockRestore();
});
/** Responses resolving after settlement are cancelled so their bodies are not leaked. */
test.each(["timeout", "cancelled"] as const)(
  "discards responses arriving after %s",
  async (reason) => {
    const controller = new AbortController();
    let resolve!: (response: Response) => void;
    const pending = checkPaymentChallenge(
      { ...options, timeoutMs: 10, signal: controller.signal },
      async () =>
        new Promise<Response>((r) => {
          resolve = r;
        }),
    );
    if (reason === "cancelled") controller.abort();
    const report = await pending;
    expect(report.code).toBe(reason);
    let cancelled = false;
    resolve(
      new Response(
        new ReadableStream({
          cancel() {
            cancelled = true;
            return new Promise(() => {});
          },
        }),
      ),
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(cancelled).toBe(true);
    expect(report.code).toBe(reason);
  },
);
/** A late rejection must be swallowed to avoid an unhandled rejection. */
test("late rejection is consumed after timeout", async () => {
  let reject!: (reason: Error) => void;
  const pending = checkPaymentChallenge(
    { ...options, timeoutMs: 5 },
    async () =>
      new Promise<Response>((_r, fail) => {
        reject = fail;
      }),
  );
  expect((await pending).code).toBe("timeout");
  reject(new Error("SECRET late failure"));
  await new Promise((r) => setTimeout(r, 0));
});
/** Successful completion detaches the listener and keeps the original report. */
test("completed requests remove cancellation listener and keep their result", async () => {
  const controller = new AbortController();
  const remove = spyOn(controller.signal, "removeEventListener");
  const report = await checkPaymentChallenge(
    { ...options, signal: controller.signal },
    async () => new Response(null, { status: 402 }),
  );
  expect(remove).toHaveBeenCalledTimes(1);
  controller.abort();
  expect(report.code).toBe("missing_header");
  remove.mockRestore();
});
/** Synchronous throws from `fetch` are mapped to `unreachable` with a redacted message. */
test("synchronous fetch errors stay redacted and remove listener", async () => {
  const controller = new AbortController();
  const remove = spyOn(controller.signal, "removeEventListener");
  const report = await checkPaymentChallenge(
    { ...options, signal: controller.signal },
    () => {
      throw new Error("SECRET");
    },
  );
  expect(report.code).toBe("unreachable");
  expect(remove).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(report)).not.toContain("SECRET");
  remove.mockRestore();
});
/** The real HTTP stack must also respect the deadline while awaiting headers. */
test("native HTTP fetch waiting for headers obeys the deadline", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async () => new Promise<Response>(() => {}),
  });
  try {
    const report = await checkPaymentChallenge({
      ...options,
      url: `${server.url}v1/stall`,
      timeoutMs: 30,
    });
    expect(report.code).toBe("timeout");
  } finally {
    await server.stop(true);
  }
});

/**
 * Boundary matrix: at exactly the deadline, a cancellation already observed
 * before `fetch` settles must take precedence over the timeout.
 */
test.each([
  [999, false, "missing_header"],
  [1000, false, "timeout"],
  [1000, true, "cancelled"],
] as const)(
  "challenge at %i ms with caller cancellation %j reports %s",
  async (elapsed, cancel, expected) => {
    const caller = new AbortController();
    const clock = spyOn(performance, "now").mockReturnValue(5000);
    let requestSignal: AbortSignal | undefined;
    let discarded = 0;
    try {
      const report = await checkPaymentChallenge(
        { ...options, signal: caller.signal, timeoutMs: 1000 },
        async (_, init) => {
          requestSignal = init.signal!;
          clock.mockReturnValue(5000 + elapsed);
          // A cancellation already observed before fetch settles must win.
          if (cancel) caller.abort("private cancellation reason");
          return new Response(
            new ReadableStream({
              cancel() {
                discarded++;
              },
            }),
            { status: 402 },
          );
        },
      );
      expect(report.code).toBe(expected);
      expect(report.status).toBe(
        expected === "missing_header" ? 402 : undefined,
      );
      expect(requestSignal?.aborted).toBe(expected !== "missing_header");
      expect(discarded).toBe(1);
      expect(JSON.stringify(report)).not.toContain(
        "private cancellation reason",
      );
    } finally {
      clock.mockRestore();
    }
  },
);

test("elapsed deadline wins when a blocking fetch settles before timers run", async () => {
  for (const outcome of ["response", "error"] as const) {
    let signal: AbortSignal | undefined;
    let discarded = 0;
    const report = await checkPaymentChallenge(
      { ...options, timeoutMs: 5 },
      async (_url, init) => {
        signal = init.signal!;
        // Simulate synchronous work that prevents the deadline timer firing.
        Bun.sleepSync(15);
        if (outcome === "error") throw new Error("late error");
        return new Response(
          new ReadableStream({
            cancel() {
              discarded++;
            },
          }),
        );
      },
    );
    expect(report.code).toBe("timeout");
    expect(report.status).toBeUndefined();
    expect(signal!.aborted).toBe(true);
    expect(discarded).toBe(outcome === "response" ? 1 : 0);
  }
});
