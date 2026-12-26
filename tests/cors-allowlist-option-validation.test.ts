import { expect, test } from "bun:test";
import { Hono } from "hono";
import { corsAllowlistValidator } from "../src/middleware/corsAllowlistValidator.js";

function captureError(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("Expected corsAllowlistValidator to throw");
}

function expectFixedError(error: unknown, message: string) {
  // Plain Error only: non-string/invalid entries must not escape as TypeError,
  // SyntaxError or any caller-supplied error object.
  expect(error).toBeInstanceOf(Error);
  expect(error).not.toBeInstanceOf(TypeError);
  expect((error as Error).name).toBe("Error");
  expect((error as Error).message).toBe(message);
}

test("rejects non-string, non-RegExp entries without throwing TypeError", () => {
  const invalidEntries: unknown[] = [
    null,
    undefined,
    17,
    true,
    {},
    [],
    () => {},
    Symbol("origin"),
    new String("https://app.example"),
    new URL("https://app.example"),
  ];
  for (const entry of invalidEntries) {
    expectFixedError(
      captureError(() =>
        corsAllowlistValidator({ allowedDomains: [entry] as never }),
      ),
      "Invalid allowed origin",
    );
  }
});

test("does not coerce RegExp-like objects into allowlist patterns", () => {
  const lookalikes: unknown[] = [
    { source: "^https://app\\.example$", flags: "" },
    { source: ".*", flags: "" },
    { source: ".*", flags: "g", exec: () => null },
  ];
  for (const entry of lookalikes) {
    expectFixedError(
      captureError(() =>
        corsAllowlistValidator({ allowedDomains: [entry] as never }),
      ),
      "Invalid allowed origin",
    );
  }
});

test("rejects RegExp subclasses with invalid or throwing pattern fields", () => {
  class ThrowingSource extends RegExp {
    override get source(): string {
      throw new Error("SECRET pattern getter");
    }
  }
  class NonStringFlags extends RegExp {
    override get flags(): string {
      return 17 as unknown as string;
    }
  }
  class InvalidFlags extends RegExp {
    override get flags(): string {
      return "zz";
    }
  }
  class NonStringSource extends RegExp {
    override get source(): string {
      return null as unknown as string;
    }
  }
  for (const entry of [
    new ThrowingSource("x"),
    new NonStringFlags("x"),
    new InvalidFlags("x"),
    new NonStringSource("x"),
  ]) {
    expectFixedError(
      captureError(() =>
        corsAllowlistValidator({ allowedDomains: [entry] as never }),
      ),
      "Invalid allowed origin",
    );
  }
  const error = captureError(() =>
    corsAllowlistValidator({
      allowedDomains: [new ThrowingSource("x")] as never,
    }),
  ) as Error;
  expect(error.message).not.toContain("SECRET");
});

test("rejects missing, null and non-array allowedDomains with fixed Errors", () => {
  for (const options of [null, undefined, 17, "https://app.example"]) {
    expectFixedError(
      captureError(() => corsAllowlistValidator(options as never)),
      "Invalid CORS allowlist options",
    );
  }
  for (const options of [
    {},
    { allowedDomains: null },
    { allowedDomains: "https://app.example" },
    { allowedDomains: new Set(["https://app.example"]) },
    { allowedDomains: { map: () => [] } },
  ]) {
    expectFixedError(
      captureError(() => corsAllowlistValidator(options as never)),
      "Invalid allowed domains",
    );
  }
});

test("valid origin strings and RegExp patterns remain accepted", async () => {
  const app = new Hono();
  app.use(
    "*",
    corsAllowlistValidator({
      allowedDomains: [
        "https://app.example",
        /^https:\/\/[a-z]+\.kite\.ai$/gy,
        new RegExp("^https://exact\\.example$", "g"),
      ],
      credentials: true,
    }),
  );
  app.get("/", (c) => c.text("ok"));
  for (const origin of [
    "https://app.example",
    "https://agent.kite.ai",
    "https://exact.example",
  ]) {
    const response = await app.request("/", { headers: { origin } });
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe(origin);
    expect(response.headers.get("access-control-allow-credentials")).toBe(
      "true",
    );
  }
  for (const origin of [
    "https://evil.example",
    "https://agent.kite.ai.evil.example",
  ]) {
    const response = await app.request("/", { headers: { origin } });
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  }
});
