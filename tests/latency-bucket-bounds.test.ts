import { expect, test } from "bun:test";
import { LatencyHistogram } from "../src/telemetry/latency-histogram.js";

test("a configured histogram distinguishes long facilitator observations", () => {
  const bounds = [0, 2500, 10000, 90000];
  const histogram = new LatencyHistogram(bounds);
  bounds[2] = 3000;
  for (const duration of [0, 2500, 2500.1, 10000, 90000, 90001])
    histogram.record(duration);

  expect(histogram.getStats()).toMatchObject({
    totalCount: 6,
    buckets: [
      { le: 0, count: 1 },
      { le: 2500, count: 1 },
      { le: 10000, count: 2 },
      { le: 90000, count: 1 },
    ],
    overflowCount: 1,
  });
  expect(new LatencyHistogram().getStats().buckets.map(({ le }) => le)).toEqual(
    [10, 25, 50, 100, 250, 500, 1000, 2500],
  );
});

test.each([[[]], [[-1]], [[10, 10]], [[10, 5]], [[Number.NaN]], [[Infinity]]])(
  "invalid histogram bounds %j are rejected at construction",
  (bounds) => {
    expect(() => new LatencyHistogram(bounds)).toThrow(
      "Invalid latency bucket bounds",
    );
  },
);
