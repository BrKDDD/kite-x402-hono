import { expect, test } from "bun:test";
import { probeService } from "../src/service-probe.js";

test.each(["?", "#"])(
  "service probe rejects an empty %s component before fetching",
  async (delimiter) => {
    let calls = 0;
    await expect(
      probeService(
        {
          origin: `https://gateway.example/${delimiter}`,
          expectedNetwork: "testnet",
        },
        async () => {
          calls++;
          return new Response(null, { status: 404 });
        },
      ),
    ).rejects.toThrow("Use an HTTPS origin");
    expect(calls).toBe(0);
  },
);
