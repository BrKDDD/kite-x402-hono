import { constants } from "node:fs";
import { open } from "node:fs/promises";

/** Read at most limit + 1 bytes, even if the file grows after stat. */
export async function readChallengeBodyFile(path: string): Promise<string> {
  const limit = 16384;
  try {
    // Nonblocking open lets us reject FIFOs without waiting for a writer.
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > limit) throw new Error();
      const bytes = Buffer.alloc(limit + 1);
      let length = 0;
      while (length < bytes.length) {
        const { bytesRead } = await file.read(
          bytes,
          length,
          bytes.length - length,
          null,
        );
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      if (length > limit) throw new Error();
      // Preserve a BOM so JSON validation rejects it rather than changing input.
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        bytes.subarray(0, length),
      );
    } finally {
      await file.close();
    }
  } catch {
    throw new Error(
      "Body file must be a readable regular UTF-8 file of at most 16384 bytes.",
    );
  }
}
