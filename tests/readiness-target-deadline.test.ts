import { expect, spyOn, test } from "bun:test";
import { ReadinessProbe } from "../src/readiness-probe.js";

test.each(["HEAD", "GET"])(
  "a late %s response cannot make an expired target healthy",
  async (lateMethod) => {
    const cancelled = Promise.withResolvers<void>();
    const methods: (string | undefined)[] = [];
    const mock = spyOn(globalThis, "fetch").mockImplementation(((
      _input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      methods.push(init?.method);
      if (init?.method !== lateMethod)
        return Promise.resolve(new Response(null, { status: 405 }));

      return new Promise<Response>((resolve) => {
        init?.signal?.addEventListener(
          "abort",
          () => {
            setTimeout(() => {
              resolve(
                lateMethod === "HEAD"
                  ? new Response(null, { status: 405 })
                  : new Response(
                      new ReadableStream({
                        cancel() {
                          cancelled.resolve();
                        },
                      }),
                    ),
              );
            }, 0);
          },
          { once: true },
        );
      });
    }) as typeof fetch);

    try {
      const probe = new ReadinessProbe().addTarget({
        name: "upstream",
        url: "https://upstream.example",
        timeoutMs: 10,
      });
      const result = await probe.check();
      expect(result.status).toBe("DOWN");
      expect(result.targets.upstream).toMatchObject({
        healthy: false,
      });
      expect(result.targets.upstream?.statusCode).toBeUndefined();
      if (lateMethod === "GET") await cancelled.promise;
      expect(methods).toEqual(
        lateMethod === "GET" ? ["HEAD", "GET"] : ["HEAD"],
      );
    } finally {
      mock.mockRestore();
    }
  },
);
