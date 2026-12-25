import { expect, spyOn, test } from "bun:test";
import { ReadinessProbe } from "../src/readiness-probe.js";

test.each([200, 405, 501])(
  "response cleanup failure preserves readiness after HEAD %i",
  async (headStatus) => {
    const head = new Response(null, { status: headStatus });
    Object.defineProperty(head, "body", {
      get() {
        throw new Error("Response body unavailable");
      },
    });
    const methods: (string | undefined)[] = [];
    const fetchMock = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async (_input: RequestInfo | URL, init?: RequestInit) => {
          methods.push(init?.method);
          return init?.method === "HEAD" ? head : new Response(null);
        },
        { preconnect: fetch.preconnect },
      ),
    );
    try {
      const probe = new ReadinessProbe().addTarget({
        name: "upstream",
        url: "https://upstream.example",
      });
      const snapshot = await probe.check();
      expect(methods).toEqual(headStatus === 200 ? ["HEAD"] : ["HEAD", "GET"]);
      expect(snapshot.status).toBe("UP");
      expect(snapshot.targets.upstream).toMatchObject({
        healthy: true,
        statusCode: 200,
      });
    } finally {
      fetchMock.mockRestore();
    }
  },
);
