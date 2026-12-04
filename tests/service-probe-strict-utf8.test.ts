import { expect, test } from "bun:test";
import { probeService } from "../src/index.js";
import { harness } from "./helpers.js";

test("malformed UTF-8 cannot pass a successful health diagnostic", async () => {
  const { app } = harness();
  const endpoint = "/healthz";
  const options = {
    origin: "https://gateway.example",
    expectedNetwork: "testnet",
  };
  const describeHealth = async (description: Uint8Array<ArrayBuffer>) => {
    const health = await app.request(endpoint);
    const json = JSON.stringify({ ...(await health.json()), description: "" });
    const prefix = new TextEncoder().encode(json.slice(0, -2));
    const bytes = new Uint8Array(prefix.length + description.length + 2);
    bytes.set(prefix);
    bytes.set(description, prefix.length);
    bytes.set([0x22, 0x7d], prefix.length + description.length);
    return probeService(options, async (url) => {
      const path = new URL(url).pathname;
      return path === endpoint
        ? new Response(bytes, {
            headers: { "content-type": "application/json" },
          })
        : app.request(path);
    });
  };

  const valid = await describeHealth(new TextEncoder().encode("健康"));
  expect(valid.ok).toBe(true);

  const malformed = await describeHealth(Uint8Array.of(0xff));
  expect(malformed.ok).toBe(false);
  expect(malformed.checks[0]).toEqual({
    path: endpoint,
    code: "invalid_response",
    status: 200,
    ok: false,
  });
});
