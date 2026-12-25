import { expect, test } from "bun:test";
import { ReadinessProbe } from "../src/index.js";

for (const unsupportedHeadStatus of [undefined, 405, 501]) {
  const probeMethod = unsupportedHeadStatus
    ? `GET after HEAD ${unsupportedHeadStatus}`
    : "HEAD";

  test(`forced readiness refresh revalidates cached HTTP responses for ${probeMethod}`, async () => {
    let originStatus = 200;
    const originMethods: string[] = [];
    const origin = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        originMethods.push(request.method);
        if (request.method === "HEAD" && unsupportedHeadStatus) {
          return new Response(null, { status: unsupportedHeadStatus });
        }
        return new Response(null, {
          status: originStatus,
          headers: { "Cache-Control": "public, max-age=3600" },
        });
      },
    });

    const cacheMethods: string[] = [];
    const cachedStatuses = new Map<string, number>();
    const cache = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const { method } = request;
        cacheMethods.push(method);
        const storedStatus = cachedStatuses.get(method);
        const revalidate = request.headers
          .get("cache-control")
          ?.split(",")
          .some((directive) => directive.trim().toLowerCase() === "no-cache");
        if (storedStatus !== undefined && !revalidate) {
          return new Response(null, {
            status: storedStatus,
            headers: { Age: "1" },
          });
        }
        const response = await fetch(origin.url, { method });
        if (response.status === 200)
          cachedStatuses.set(method, response.status);
        return response;
      },
    });

    try {
      const probe = new ReadinessProbe({ cacheTtlMs: 60_000 }).addTarget({
        name: "upstream",
        url: cache.url.href,
      });
      const methods = unsupportedHeadStatus ? ["HEAD", "GET"] : ["HEAD"];
      expect(await probe.check()).toMatchObject({
        status: "UP",
        cached: false,
        targets: { upstream: { healthy: true, statusCode: 200 } },
      });
      expect(cacheMethods).toEqual(methods);

      originStatus = 503;
      expect(await probe.check()).toMatchObject({ status: "UP", cached: true });
      expect(cacheMethods).toEqual(methods);

      const [refreshed, joined] = await Promise.all([
        probe.check(true),
        probe.check(),
      ]);
      expect(refreshed).toMatchObject({
        status: "DOWN",
        cached: false,
        targets: { upstream: { healthy: false, statusCode: 503 } },
      });
      expect(joined).toEqual(refreshed);
      expect(await probe.check()).toMatchObject({
        status: "DOWN",
        cached: true,
      });
      expect(cacheMethods).toEqual([...methods, ...methods]);
      expect(originMethods).toEqual(cacheMethods);
    } finally {
      await Promise.all([cache.stop(true), origin.stop(true)]);
    }
  });
}
