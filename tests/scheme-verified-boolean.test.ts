import { test, expect } from "bun:test";
import { Hono } from "hono";
import { createSchemeValidator } from "../src/middleware/scheme-validator.js";

const POLICY_ERROR = "payment_policy_not_satisfied";

function makeValidatorApp(options: {
  facilitatorRequired: boolean;
  facilitatorVerified: unknown;
}): Hono {
  const app = new Hono();
  app.use(
    "*",
    createSchemeValidator(
      {
        acceptedSchemes: ["exact"],
        minAmountUsd: 1,
        facilitatorRequired: options.facilitatorRequired,
      },
      () => ({
        scheme: "exact",
        amountUsd: 1,
        facilitatorVerified: options.facilitatorVerified as boolean,
      }),
    ),
  );
  app.get("/", (c) => c.text("accepted"));
  return app;
}

test.each(["false", "true", 1, {}, []]) (
  "required verification rejects a non-boolean flag %j",
  async (flag) => {
    const app = makeValidatorApp({
      facilitatorRequired: true,
      facilitatorVerified: flag,
    });
    const response = await app.request("http://localhost/");
    expect(response.status).toBe(402);
    expect((await response.json()).error).toBe(POLICY_ERROR);
  },
);

test("boolean verification and an optional facilitator retain their intended behavior", async () => {
  for (const [required, verified, status] of [
    [true, true, 200],
    [true, false, 402],
    [false, false, 200],
  ] as const) {
    const app = makeValidatorApp({
      facilitatorRequired: required,
      facilitatorVerified: verified,
    });
    expect((await app.request("http://localhost/")).status).toBe(status);
  }
});
