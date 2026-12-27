import { Hono } from "hono";
import { streamSSE } from "hono/streaming";

const args = process.argv.slice(2);
if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
  console.log(
    "Usage: bun run example [--help]\n" +
      "Starts the local demo upstream on 127.0.0.1.\n" +
      "Set EXAMPLE_UPSTREAM_PORT to 0 for a free port or to 1–65535 (default: 8081).",
  );
  process.exit(0);
}
if (args.length > 0) {
  console.error("Unsupported example argument. Use bun run example --help.");
  process.exit(1);
}

const rawPort = process.env.EXAMPLE_UPSTREAM_PORT ?? "8081";
const port = Number(rawPort);
if (!/^\d+$/.test(rawPort) || port > 65535) {
  console.error("EXAMPLE_UPSTREAM_PORT must be an integer from 0 to 65535.");
  process.exit(1);
}

const app = new Hono();
app.get("/events", (c) =>
  streamSSE(c, async (stream) => {
    await stream.writeSSE({ event: "preview", data: "你好 Kite", id: "1" });
    await stream.writeSSE({ event: "done", data: "complete", id: "2" });
  }),
);
app.get("/healthz", (c) => c.json({ ok: true }));
app.get("/echo", (c) =>
  c.json({
    message: c.req.query("message") ?? "Hello from Kite",
    method: c.req.method,
  }),
);
app.post("/echo", async (c) =>
  c.json({ body: await c.req.text(), method: c.req.method }),
);
app.on(["GET", "POST"], "/rate-limited", (c) => {
  c.header("Retry-After", "5");
  c.header("Cache-Control", "no-store");
  return c.json({ error: "demonstration_rate_limit" }, 429);
});
app.on(["GET", "POST"], "/fail", (c) =>
  c.json({ error: "demonstration_upstream_failure" }, 503),
);
try {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch: app.fetch,
  });
  console.log(`Example upstream: ${server.url}`);
} catch (error) {
  if (
    !(error instanceof Error && "code" in error && error.code === "EADDRINUSE")
  )
    throw error;
  console.error(
    `Example upstream port ${port} is already in use. Retry with EXAMPLE_UPSTREAM_PORT=0 to choose a free port.`,
  );
  process.exitCode = 1;
}
