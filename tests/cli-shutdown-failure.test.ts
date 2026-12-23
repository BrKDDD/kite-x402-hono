import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

test.each(["reject", "throw", "resolve"])(
  "CLI handles a graceful stop that will %s",
  (outcome) => {
    const script = `
      process.argv.splice(2);
      const outcome = ${JSON.stringify(outcome)};
      Bun.serve = () => ({
        url: new URL("http://127.0.0.1:8080/"),
        stop(force) {
          console.log("stop=" + force);
          if (force || outcome === "resolve") return Promise.resolve();
          if (outcome === "throw") throw new Error("DRAIN_DETAIL");
          return Promise.reject(new Error("DRAIN_DETAIL"));
        },
      });
      process.on("unhandledRejection", () => {
        console.error("UNHANDLED_DRAIN");
        process.exitCode = 1;
      });
      await import(${JSON.stringify(cli)});
      process.emit("SIGTERM", "SIGTERM");
    `;
    const child = Bun.spawnSync(
      [process.execPath, "--no-env-file", "-e", script],
      {
        env: {
          PATH: process.env.PATH,
          PAY_TO: "0x0000000000000000000000000000000000000001",
          UPSTREAM_URL: "http://127.0.0.1:1",
          KITE_NETWORK: "testnet",
          SHUTDOWN_TIMEOUT_MS: "60000",
        },
        stdout: "pipe",
        stderr: "pipe",
        timeout: 4000,
      },
    );
    const stops = child.stdout
      .toString()
      .split(/\r?\n/)
      .filter((line) => line.startsWith("stop="));
    const stderr = child.stderr.toString();
    expect(stderr).not.toContain("UNHANDLED_DRAIN");
    expect(stderr).not.toContain("DRAIN_DETAIL");
    if (outcome === "resolve") {
      expect(stops).toEqual(["stop=false"]);
      expect(child.exitCode).toBe(0);
      expect(stderr).toBe("");
    } else {
      expect(stops).toEqual(["stop=false", "stop=true"]);
      expect(child.exitCode).toBe(1);
      expect(stderr).toContain(
        "Graceful shutdown failed, forcing connection close.",
      );
    }
  },
);
