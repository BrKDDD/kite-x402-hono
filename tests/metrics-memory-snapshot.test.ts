import { expect, spyOn, test } from "bun:test";
import { harness } from "./helpers.js";

test("each metrics scrape returns memory counters from one fresh sample", async () => {
  const { app } = harness();
  const sample = spyOn(process, "memoryUsage");
  try {
    for (const size of [1024, 2048]) {
      sample.mockReturnValueOnce({
        rss: size,
        heapUsed: size / 4,
        heapTotal: size / 2,
        external: 0,
        arrayBuffers: 0,
      });
      const response = await app.request("/metrics");
      expect((await response.json()).memory).toEqual({
        rss: size,
        heap_used: size / 4,
        heap_total: size / 2,
      });
    }
    expect(sample).toHaveBeenCalledTimes(2);
  } finally {
    sample.mockRestore();
  }
});
