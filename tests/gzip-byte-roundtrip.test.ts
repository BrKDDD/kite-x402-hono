import { expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import { gunzipSync } from "node:zlib";
import { compressGzip } from "../src/index.js";

// 调用方需要可解压的原始字节；不固定压缩率或跨平台可能不同的压缩输出。
const samples = [
  ["empty payload", Buffer.alloc(0)],
  ["UTF-8 and embedded NUL", Buffer.from("Kite 压缩回归 🪁\u0000零字节")],
  [
    "all byte values",
    Buffer.from(Array.from({ length: 8192 }, (_, index) => index % 256)),
  ],
  [
    "large JSON response",
    Buffer.from(
      JSON.stringify(
        Array.from({ length: 512 }, (_, index) => ({
          name: `offline-item-${index}`,
          description: "合成响应数据，不代表真实付款或链上凭证",
        })),
      ),
    ),
  ],
] as const;

test.each(samples)(
  "gzip preserves %s without changing the input",
  async (_, input) => {
    const original = Buffer.from(input);
    const compressed = await compressGzip(input);

    expect(Buffer.isBuffer(compressed)).toBe(true);
    expect(compressed).not.toBe(input);
    expect(compressed.subarray(0, 3).toString("hex")).toBe("1f8b08");
    expect(gunzipSync(compressed)).toEqual(original);
    expect(input).toEqual(original);
  },
);

test("gzip reads only the requested Buffer view", async () => {
  const prefix = Buffer.from("unrelated prefix");
  const payload = Buffer.from([0, 255, 128, 1, 0, 254]);
  const backing = Buffer.concat([
    prefix,
    payload,
    Buffer.from("unrelated suffix"),
  ]);
  const original = Buffer.from(backing);
  const view = backing.subarray(prefix.length, prefix.length + payload.length);

  // Buffer 视图可能共享更大的底层内存，不能把前后相邻请求的数据一起压缩。
  expect(view.byteOffset).toBeGreaterThan(backing.byteOffset);
  expect(gunzipSync(await compressGzip(view))).toEqual(payload);
  expect(backing).toEqual(original);
});

test("concurrent gzip calls retain independent payloads and result buffers", async () => {
  const inputs = Array.from({ length: 32 }, (_, index) =>
    Buffer.from(`request-${index}\u0000${"合成内容".repeat(index + 1)}`),
  );
  const originals = inputs.map((input) => Buffer.from(input));
  const results = await Promise.all(inputs.map((input) => compressGzip(input)));

  // 只检查每次调用的归属与所有权，不以调度顺序或压缩耗时作为正确性证据。
  expect(new Set(results).size).toBe(inputs.length);
  expect(results.map((result) => gunzipSync(result))).toEqual(originals);
  expect(inputs).toEqual(originals);
});

test("unsupported input rejects through the returned Promise", async () => {
  // JavaScript 调用方传入不支持的值时仍获得可捕获的 Promise 拒绝。
  const pending = compressGzip({} as unknown as Buffer);
  expect(pending).toBeInstanceOf(Promise);
  await expect(pending).rejects.toBeInstanceOf(TypeError);
});
