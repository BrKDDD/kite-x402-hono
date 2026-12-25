import { expect, test } from "bun:test";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const message = "Configuration check could not be completed.";

test.each([true, false])(
  "preflight module initialization failure preserves CLI output mode (json=%s)",
  async (json) => {
    const directory = await mkdtemp(join(tmpdir(), "kite-preflight-load-"));
    try {
      const cli = join(directory, "cli.ts");
      await copyFile(new URL("../src/cli.ts", import.meta.url), cli);
      await writeFile(
        join(directory, "config-preflight.js"),
        'throw new Error("INTERNAL_PREFLIGHT_FAILURE");\nexport {};\n',
      );
      const child = Bun.spawnSync(
        [
          process.execPath,
          "--no-env-file",
          cli,
          "--check-config",
          ...(json ? ["--json"] : []),
        ],
        {
          cwd: directory,
          env: { PATH: process.env.PATH },
          stdout: "pipe",
          stderr: "pipe",
          timeout: 4000,
        },
      );
      const stdout = child.stdout.toString();
      const stderr = child.stderr.toString();
      expect(child.exitCode).toBe(1);
      expect(stdout + stderr).not.toContain("INTERNAL_PREFLIGHT_FAILURE");
      if (json) {
        expect(stderr).toBe("");
        expect(JSON.parse(stdout)).toEqual({ ok: false, error: message });
      } else {
        expect(stdout).toBe("");
        expect(stderr.trim()).toBe(message);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);
