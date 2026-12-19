import { expect, test } from "bun:test";
import { Hono } from "hono";
import { structuredErrorLogger } from "../src/index.js";

function failingApp(handler: ReturnType<typeof structuredErrorLogger>): Hono {
  const app = new Hono();
  app.onError(handler);
  app.get("/fail", async () => {
    await Promise.resolve();
    throw new Error("secret-stack-value");
  });
  return app;
}

test("includeStack is captured once when the handler is created", async () => {
  const logs: string[] = [];
  let reads = 0;
  const app = failingApp(
    structuredErrorLogger({
      get includeStack() {
        reads++;
        return reads === 1 ? false : true;
      },
      sink: (line) => logs.push(line),
    }),
  );

  expect((await app.request("/fail")).status).toBe(500);
  expect((await app.request("/fail")).status).toBe(500);

  expect(reads).toBe(1);
  expect(logs).toHaveLength(2);
  for (const line of logs) {
    expect("stack" in JSON.parse(line)).toBe(false);
  }
});

test("only literal true includeStack enables stack logging", async () => {
  const logs: string[] = [];
  const app = failingApp(
    structuredErrorLogger({
      includeStack: "false" as unknown as boolean,
      sink: (line) => logs.push(line),
    }),
  );

  expect((await app.request("/fail")).status).toBe(500);
  expect(logs).toHaveLength(1);
  expect(JSON.parse(logs[0]!).stack).toBeUndefined();
  expect(logs[0]).not.toContain("secret-stack-value");
});

test("a stateful includeStack getter cannot drop later error logs", async () => {
  const logs: string[] = [];
  let reads = 0;
  const app = failingApp(
    structuredErrorLogger({
      get includeStack() {
        reads++;
        if (reads === 1) return false;
        throw new Error("option getter failed");
      },
      sink: (line) => logs.push(line),
    }),
  );

  expect((await app.request("/fail")).status).toBe(500);
  expect((await app.request("/fail")).status).toBe(500);

  expect(logs).toHaveLength(2);
  for (const line of logs) {
    expect(JSON.parse(line).error).toBe("internal_error");
  }
});
