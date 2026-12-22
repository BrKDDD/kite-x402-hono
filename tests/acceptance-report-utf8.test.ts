import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

function malformedUtf8Report(): Buffer {
  return Buffer.concat([
    Buffer.from('{"note":"'),
    Buffer.from([0xff]),
    Buffer.from('"}'),
  ]);
}

test("saved acceptance reports reject malformed UTF-8 before producing a summary", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kite-acceptance-utf8-"));
  try {
    const localPath = join(directory, "local.json");
    const deliveryPath = join(directory, "delivery.json");
    const entrypoint = fileURLToPath(
      new URL("../src/acceptance-report.ts", import.meta.url),
    );
    await writeFile(deliveryPath, "{}");
    await writeFile(localPath, malformedUtf8Report());

    const child = Bun.spawnSync(
      [
        process.execPath,
        "--no-env-file",
        entrypoint,
        "--from-reports",
        localPath,
        deliveryPath,
        "--json",
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(child.exitCode).toBe(1);
    expect(child.stdout.toString()).toBe("");
    expect(child.stderr.toString()).toBe(
      "Local acceptance report could not be read as UTF-8 JSON.\n",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
