import { expect, test } from "bun:test";
import { ReadinessProbe } from "../src/index.js";

test("duplicate target names cannot hide a result or invalidate the live cache", async () => {
  const requests: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const pathname = new URL(request.url).pathname;
      requests.push(pathname);
      return new Response(null, {
        status: pathname === "/healthy" ? 200 : 503,
      });
    },
  });
  try {
    const probe = new ReadinessProbe();
    probe.addTarget({
      name: "facilitator",
      url: new URL("/healthy", server.url).href,
    });
    expect((await probe.check()).status).toBe("UP");
    expect(() =>
      probe.addTarget({
        name: "facilitator",
        url: new URL("/unhealthy", server.url).href,
      }),
    ).toThrow("Duplicate readiness target name");
    const cached = await probe.check();
    expect(cached.cached).toBe(true);
    expect(cached.targets.facilitator?.healthy).toBe(true);
    expect(requests).toEqual(["/healthy"]);
  } finally {
    await server.stop(true);
  }
});
