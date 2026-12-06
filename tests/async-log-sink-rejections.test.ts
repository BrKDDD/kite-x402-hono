import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

test.each([
  ["access", "app.use('*', createAccessLogger({}, sink));", 200],
  ["error", "app.onError(structuredErrorLogger({ sink }));", 500],
] as const)(
  "a rejected asynchronous %s log sink leaves the process running",
  async (kind, install, expectedStatus) => {
    const program = [
      'import { Hono } from "hono";',
      'import { createAccessLogger, structuredErrorLogger } from "./src/index.ts";',
      "const app = new Hono();",
      "const sink = async () => { await Bun.sleep(1); throw new Error('log-sink-rejected'); };",
      install,
      kind === "access"
        ? "app.get('/', (c) => c.text('ok'));"
        : "app.get('/', () => { throw new Error('fixture'); });",
      "console.log((await app.request('/')).status);",
      "await Bun.sleep(30);",
      "console.log('still running');",
    ].join("\n");
    const child = Bun.spawn(
      [process.execPath, "--no-env-file", "-e", program],
      {
        cwd: root,
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const timeout = setTimeout(() => child.kill(), 2_000);
    try {
      const [exit, output, errors] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      expect(exit).toBe(0);
      expect(output.trim().split("\n")).toEqual([
        String(expectedStatus),
        "still running",
      ]);
      expect(errors).not.toContain("log-sink-rejected");
    } finally {
      clearTimeout(timeout);
    }
  },
);
