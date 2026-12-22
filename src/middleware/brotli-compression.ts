import zlib from "zlib";

export function shouldCompress(
  contentLength: number,
  mimeType = "application/json",
): boolean {
  if (!Number.isFinite(contentLength) || contentLength < 1024) return false;
  if (typeof mimeType !== "string") return false;
  const [value = ""] = mimeType.split(";", 1);
  const mediaType = value.trim().toLowerCase();
  return (
    mediaType.startsWith("text/") ||
    mediaType.endsWith("+json") ||
    mediaType === "application/json" ||
    mediaType === "application/json-seq" ||
    mediaType === "application/ndjson" ||
    mediaType === "application/x-ndjson" ||
    mediaType === "application/javascript" ||
    mediaType === "application/x-javascript"
  );
}

export function compressGzip(buffer: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    zlib.gzip(buffer, (err, res) => {
      if (err) reject(err);
      else resolve(res);
    });
  });
}
