import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

const example = fileURLToPath(
  new URL("../examples/upstream.ts", import.meta.url),
);

test.each(["--help", "-h"])(
  "example %s prints the loopback setup without requiring a valid port",
  (flag) => {
    const result = Bun.spawnSync(
      [process.execPath, "--no-env-file", example, flag],
      {
        env: { ...process.env, EXAMPLE_UPSTREAM_PORT: "invalid" },
        stdout: "pipe",
        stderr: "pipe",
        timeout: 3000,
      },
    );
    expect(result.exitCode).toBe(0);
    expect(result.stderr.toString()).toBe("");
    expect(result.stdout.toString()).toContain("EXAMPLE_UPSTREAM_PORT");
    expect(result.stdout.toString()).toContain("127.0.0.1");
    expect(result.stdout.toString()).not.toContain("Example upstream:");
  },
);

test("example rejects unexpected flags before starting", () => {
  const result = Bun.spawnSync(
    [process.execPath, "--no-env-file", example, "--unknown"],
    {
      env: { ...process.env, EXAMPLE_UPSTREAM_PORT: "0" },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 3000,
    },
  );
  expect(result.exitCode).toBe(1);
  expect(result.stdout.toString()).toBe("");
  expect(result.stderr.toString()).toContain("bun run example --help");
});

test("two example servers can run on independently assigned loopback ports", async () => {
  const servers = Array.from({ length: 2 }, () =>
    Bun.spawn([process.execPath, "--no-env-file", example], {
      env: { ...process.env, EXAMPLE_UPSTREAM_PORT: "0" },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 3000,
    }),
  );
  try {
    const urls = await Promise.all(
      servers.map(async (server) => {
        const output = server.stdout.getReader();
        try {
          const decoder = new TextDecoder();
          let line = "";
          while (!line.includes("\n")) {
            const { done, value } = await output.read();
            if (done)
              throw new Error("Example exited without printing its URL.");
            line += decoder.decode(value, { stream: true });
          }
          expect(line).toStartWith("Example upstream: ");
          return new URL(line.trim().slice("Example upstream: ".length));
        } finally {
          output.releaseLock();
        }
      }),
    );
    expect(new Set(urls.map((url) => url.port)).size).toBe(2);
    for (const url of urls) {
      expect(url.hostname).toBe("127.0.0.1");
      const health = await fetch(new URL("/healthz", url), {
        signal: AbortSignal.timeout(1000),
      });
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual({ ok: true });
      const response = await fetch(new URL("/echo?message=hello", url), {
        signal: AbortSignal.timeout(1000),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        message: "hello",
        method: "GET",
      });
    }
    const payload = '{\n  "message": "你好 Kite"\n}\n';
    const echo = await fetch(new URL("/echo", urls[0]!), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: payload,
      signal: AbortSignal.timeout(1000),
    });
    expect(echo.status).toBe(200);
    expect(await echo.json()).toEqual({ body: payload, method: "POST" });

    const events = await fetch(new URL("/events", urls[0]!), {
      signal: AbortSignal.timeout(1000),
    });
    expect(events.status).toBe(200);
    expect(events.headers.get("content-type")).toStartWith("text/event-stream");
    expect((await events.text()).trim().split("\n\n")).toEqual([
      "event: preview\ndata: 你好 Kite\nid: 1",
      "event: done\ndata: complete\nid: 2",
    ]);

    for (const method of ["GET", "POST"]) {
      const limited = await fetch(new URL("/rate-limited", urls[0]!), {
        method,
        signal: AbortSignal.timeout(1000),
      });
      expect(limited.status).toBe(429);
      expect(limited.headers.get("retry-after")).toBe("5");
      expect(limited.headers.get("cache-control")).toBe("no-store");
      expect(await limited.json()).toEqual({
        error: "demonstration_rate_limit",
      });
    }

    const failure = await fetch(new URL("/fail", urls[0]!), {
      method: "POST",
      body: '{"message":"hello"}',
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(1000),
    });
    expect(failure.status).toBe(503);
    expect(await failure.json()).toEqual({
      error: "demonstration_upstream_failure",
    });
  } finally {
    servers.forEach((server) => server.kill());
    await Promise.all(servers.map((server) => server.exited));
  }
});

test.each(["65536", "-1", "1.5", ""])(
  "example rejects invalid port %j before listening",
  (port) => {
    const result = Bun.spawnSync([process.execPath, "--no-env-file", example], {
      env: { ...process.env, EXAMPLE_UPSTREAM_PORT: port },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 2000,
    });
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toBe("");
    expect(result.stderr.toString()).toContain(
      "EXAMPLE_UPSTREAM_PORT must be an integer from 0 to 65535.",
    );
  },
);

test("an occupied example port reports how to choose an available port", async () => {
  const listener = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("existing listener"),
  });
  try {
    const result = Bun.spawnSync([process.execPath, "--no-env-file", example], {
      env: { ...process.env, EXAMPLE_UPSTREAM_PORT: String(listener.port) },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 3000,
    });
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toBe("");
    expect(result.stderr.toString().trim()).toBe(
      `Example upstream port ${listener.port} is already in use. Retry with EXAMPLE_UPSTREAM_PORT=0 to choose a free port.`,
    );
  } finally {
    await listener.stop(true);
  }
});
