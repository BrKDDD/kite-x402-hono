import { expect, test } from "bun:test";

const cli = new URL("../src/cli.ts", import.meta.url).href;

test.each(["SIGINT", "SIGTERM"])(
  "the CLI handles a second %s during graceful shutdown",
  (signal) => {
    const script = `
      import assert from "node:assert/strict";

      const cli = ${JSON.stringify(cli)};
      const signal = ${JSON.stringify(signal)};
      process.argv = [process.execPath, cli];
      const drain = Promise.withResolvers();
      const stops = [];
      Bun.serve = () => ({
        url: new URL("http://127.0.0.1:8080"),
        stop(force) {
          stops.push(force);
          return drain.promise;
        },
      });

      await import(cli);
      try {
        assert.equal(process.emit(signal), true, "first signal must be handled");
        assert.deepEqual(stops, [false]);
        assert.equal(process.emit(signal), true, "repeat must be handled during drain");
        assert.deepEqual(stops, [false]);
      } finally {
        drain.resolve();
      }
    `;
    const child = Bun.spawnSync(
      [process.execPath, "--no-env-file", "-e", script],
      {
        env: {
          PAY_TO: "0x0000000000000000000000000000000000000001",
          KITE_NETWORK: "testnet",
          UPSTREAM_URL: "http://127.0.0.1:1",
          FACILITATOR_URL: "http://127.0.0.1:1",
        },
        stdout: "pipe",
        stderr: "pipe",
        timeout: 4000,
      },
    );
    expect(child.stderr.toString()).toBe("");
    expect(child.exitCode).toBe(0);
  },
);
