import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { corsAllowlistValidator } from "../src/middleware/corsAllowlistValidator.js";

/**
 * Independent reference model for corsAllowlistValidator's origin decision.
 *
 * The model re-derives "is this origin allowed?" from the documented contract
 * without calling the middleware's own matcher:
 *   - a serialized origin is a URL whose protocol is http/https AND whose
 *     `origin` string equals the input verbatim;
 *   - a string pattern allows only exact equality;
 *   - a RegExp pattern allows only on a full match (index 0 and match text ===
 *     the whole origin), with g/y flags removed so repeated exec is stable.
 *
 * The decision is cross-checked against the middleware's actual response
 * (preflight 204 vs 403, or the `access-control-allow-origin` header on a
 * normal GET). This pins the security boundary that a prefix regex must not
 * admit a lookalike origin such as `https://app.example.evil.tld`.
 *
 * This is a coverage/regression improvement; the production behaviour is
 * expected to be correct. No production defect is claimed.
 */

type Pattern = string | RegExp;

/** Independent serialized-origin check (no import from production). */
function referenceIsSerializedOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.origin === origin
    );
  } catch {
    return false;
  }
}

/** Independent re-derivation of the allow decision. */
function referenceAllowed(
  origin: string | undefined,
  patterns: readonly Pattern[],
): boolean {
  if (!origin || !referenceIsSerializedOrigin(origin)) return false;
  for (const p of patterns) {
    if (typeof p === "string") {
      if (p === origin) return true;
    } else {
      const re = new RegExp(p.source, p.flags.replace(/[gy]/g, ""));
      const match = re.exec(origin);
      if (match !== null && match.index === 0 && match[0] === origin)
        return true;
    }
  }
  return false;
}

/** Build a Hono app using the middleware under test with the given patterns. */
function appWith(patterns: Pattern[]): Hono {
  const app = new Hono();
  app.use("*", corsAllowlistValidator({ allowedDomains: patterns }));
  app.get("/v1/echo", (c) => c.json({ ok: true }));
  return app;
}

async function preflightAllowed(
  app: Hono,
  origin: string,
  method = "POST",
  requestedHeaders?: string,
): Promise<boolean> {
  const headers: Record<string, string> = {
    origin,
    "access-control-request-method": method,
  };
  if (requestedHeaders !== undefined)
    headers["access-control-request-headers"] = requestedHeaders;
  const res = await app.request("/v1/echo", { method: "OPTIONS", headers });
  return res.status === 204;
}

async function normalAllowed(app: Hono, origin: string): Promise<boolean> {
  const res = await app.request("/v1/echo", { headers: { origin } });
  return res.headers.get("access-control-allow-origin") === origin;
}

describe("corsAllowlistValidator — independent origin reference model", () => {
  test("preflight verdict matches the model for exact string patterns", async () => {
    const patterns: Pattern[] = [
      "https://app.example",
      "http://localhost:3000",
    ];
    const app = appWith(patterns);
    const origins = [
      "https://app.example",
      "http://localhost:3000",
      "https://app.example.evil.tld",
      "https://evil.example",
      "https://APP.example", // case-sensitive origin
      "http://app.example", // scheme mismatch
      "https://app.example:443", // explicit default port changes serialized origin
      "null",
      "https://app.example/path",
    ];
    for (const origin of origins) {
      expect(await preflightAllowed(app, origin), origin).toBe(
        referenceAllowed(origin, patterns),
      );
    }
  });

  test("normal-request allow-origin matches the model for exact string patterns", async () => {
    const patterns: Pattern[] = ["https://app.example"];
    const app = appWith(patterns);
    for (const origin of [
      "https://app.example",
      "https://app.example.evil.tld",
      "https://evil.example",
      "http://app.example",
    ]) {
      expect(await normalAllowed(app, origin), origin).toBe(
        referenceAllowed(origin, patterns),
      );
    }
  });

  test("regex patterns require a full match, not a prefix", async () => {
    // A common misconfiguration: anchoring the start but not the end. The
    // middleware must still reject a lookalike origin that only shares a prefix.
    const patterns: Pattern[] = [/^https:\/\/app\.example/];
    const app = appWith(patterns);
    for (const origin of [
      "https://app.example",
      "https://app.example.evil.tld", // shares the prefix
      "https://app.exampleX",
      "https://sub.app.example",
    ]) {
      expect(await preflightAllowed(app, origin), origin).toBe(
        referenceAllowed(origin, patterns),
      );
    }
    // The model itself distinguishes the intended origin from a prefix hit.
    expect(referenceAllowed("https://app.example", patterns)).toBe(true);
    expect(referenceAllowed("https://app.example.evil.tld", patterns)).toBe(
      false,
    );
  });

  test("global/sticky regex flags do not change the decision across repeated calls", async () => {
    const patterns: Pattern[] = [/https:\/\/app\.example/gi];
    const app = appWith(patterns);
    // Repeated identical preflights must agree: a leftover lastIndex from a
    // g/y regex would otherwise make every other call flip to denied.
    for (let i = 0; i < 6; i++) {
      expect(
        await preflightAllowed(app, "https://app.example"),
        `call ${i}`,
      ).toBe(referenceAllowed("https://app.example", patterns));
    }
    expect(await preflightAllowed(app, "https://evil.example")).toBe(false);
  });

  test("preflight method and requested-header whitelist gate the verdict", async () => {
    const patterns: Pattern[] = ["https://app.example"];
    const app = appWith(patterns);
    const allowedMethods = [
      "GET",
      "HEAD",
      "POST",
      "PUT",
      "PATCH",
      "DELETE",
      "OPTIONS",
    ];
    for (const method of allowedMethods) {
      expect(
        await preflightAllowed(app, "https://app.example", method),
        method,
      ).toBe(true);
    }
    for (const method of ["TRACE", "CONNECT", "PROPFIND", "post"]) {
      expect(
        await preflightAllowed(app, "https://app.example", method),
        method,
      ).toBe(false);
    }
    // Requested headers are case-insensitive and whitespace-trimmed.
    expect(
      await preflightAllowed(
        app,
        "https://app.example",
        "POST",
        "Content-Type, Authorization",
      ),
    ).toBe(true);
    expect(
      await preflightAllowed(
        app,
        "https://app.example",
        "POST",
        "content-type, x-evil",
      ),
    ).toBe(false);
  });

  test("constructor rejects a non-serialized string pattern", () => {
    for (const bad of [
      "https://app.example/path",
      "https://app.example#f",
      "not-a-url",
      "null",
    ]) {
      expect(() => corsAllowlistValidator({ allowedDomains: [bad] })).toThrow(
        "Invalid allowed origin",
      );
    }
    expect(() =>
      corsAllowlistValidator({ allowedDomains: ["https://app.example"] }),
    ).not.toThrow();
  });
});
