import { constants } from "node:fs";
import { open } from "node:fs/promises";

/**
 * Read the `--body-file` challenge body from disk, enforcing a hard 16384-byte cap.
 *
 * The file must be a readable regular file containing valid UTF-8. Any failure
 * (missing path, FIFO or other non-regular file, oversize content, invalid UTF-8)
 * is reported as a single generic `Error` so callers cannot distinguish filesystem
 * details from content validation problems.
 *
 * At most `limit + 1` bytes are read, even if the file grows after `stat`, so the
 * size check cannot be bypassed by concurrent writes.
 *
 * @param path Filesystem path to the challenge body file.
 * @returns The decoded UTF-8 contents, with any leading BOM preserved.
 * @throws {Error} If the file is unreadable, not a regular file, larger than
 * 16384 bytes, or not valid UTF-8.
 */
export async function readChallengeBodyFile(path: string): Promise<string> {
  const limit = 16384;
  try {
    // Nonblocking open lets us reject FIFOs without waiting for a writer.
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > limit) throw new Error();
      // Read one extra byte so growth past the limit is detected below.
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
