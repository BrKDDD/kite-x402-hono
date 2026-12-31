import zlib from "zlib";

// RFC 9110 sections 5.6.2 and 8.3.1: both sides of the slash must be tokens.
const mediaToken = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

export function shouldCompress(
  contentLength: number,
  mimeType = "application/json",
): boolean {
  if (!Number.isFinite(contentLength) || contentLength < 1024) return false;
  if (typeof mimeType !== "string") return false;
  const [value = ""] = mimeType.split(";", 1);
  const essence = value.trim();
  const [type = "", subtype = "", extra] = essence.split("/", 3);
  if (
    extra !== undefined ||
    !mediaToken.test(type) ||
    !mediaToken.test(subtype)
  )
    return false;

  const mediaType = essence.toLowerCase();
  return (
    mediaType.startsWith("text/") ||
    (subtype.length > "+json".length && mediaType.endsWith("+json")) ||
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
