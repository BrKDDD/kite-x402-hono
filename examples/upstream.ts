import { Hono } from "hono";

const rawPort = process.env.EXAMPLE_UPSTREAM_PORT ?? "8081";
const port = Number(rawPort);
if (!/^\d+$/.test(rawPort) || port > 65535) {
  console.error("EXAMPLE_UPSTREAM_PORT must be an integer from 0 to 65535.");
  process.exit(1);
}

const app = new Hono();
app.get("/echo", (c) =>
  c.json({
    message: c.req.query("message") ?? "Hello from Kite",
    method: c.req.method,
  }),
);
app.post("/echo", async (c) =>
  c.json({ body: await c.req.text(), method: c.req.method }),
);
app.get("/fail", (c) =>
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
