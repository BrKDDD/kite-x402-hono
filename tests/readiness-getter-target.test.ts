import { expect, test } from "bun:test";
import { ReadinessProbe, type ProbeTarget } from "../src/readiness-probe.js";

test("readiness probes targets registered through class getters", async () => {
  const requests: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      requests.push(`${request.method} ${new URL(request.url).pathname}`);
      return new Response(null, { status: 204 });
    },
  });

  class UpstreamTarget implements ProbeTarget {
    get name() {
      return "upstream";
    }

    get url() {
      return new URL("/health", server.url).href;
    }
  }

  try {
    const probe = new ReadinessProbe().addTarget(new UpstreamTarget());
    const snapshot = await probe.check();

    expect(snapshot.status).toBe("UP");
    expect(Object.keys(snapshot.targets)).toEqual(["upstream"]);
    expect(snapshot.targets.upstream).toMatchObject({
      name: "upstream",
      healthy: true,
      statusCode: 204,
    });
    expect(requests).toEqual(["HEAD /health"]);
  } finally {
    await server.stop(true);
  }
});
