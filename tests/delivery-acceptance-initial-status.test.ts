import { expect, spyOn, test } from "bun:test";
import { runDeliveryAcceptance } from "../src/delivery-acceptance.js";

test("delivery acceptance records the HTTP status of a failed initial challenge", async () => {
  const fetchMock = spyOn(globalThis, "fetch").mockImplementation(
    (async (_input, _init) =>
      new Response(null, { status: 503 })) as typeof fetch,
  );
  try {
    const report = await runDeliveryAcceptance();

    expect(report.ok).toBe(false);
    expect(report.retries).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(report.scenarios.map(({ status, ok }) => ({ status, ok }))).toEqual(
      Array.from({ length: 5 }, () => ({ status: 503, ok: false })),
    );
  } finally {
    fetchMock.mockRestore();
  }
});
