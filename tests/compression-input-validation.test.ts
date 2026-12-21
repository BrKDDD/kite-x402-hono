import { describe, expect, test } from "bun:test";
import { shouldCompress } from "../src/index.js";

describe("shouldCompress input validation", () => {
  test("rejects non-finite and non-numeric content lengths", () => {
    const cases: [string, unknown][] = [
      ["NaN", NaN],
      ["Infinity", Infinity],
      ["-Infinity", -Infinity],
      ["undefined", undefined],
      ["null", null],
      ["numeric string", "2048"],
      ["boolean", true],
      ["object", {}],
      ["boxed number", new Number(2048)],
    ];
    for (const [label, value] of cases) {
      expect(shouldCompress(value as number, "application/json"), label).toBe(
        false,
      );
    }
  });

  test("rejects non-string media types without throwing", () => {
    for (const mimeType of [
      null,
      123,
      true,
      {},
      [],
      Symbol("json"),
      new String("application/json"),
    ]) {
      expect(() => shouldCompress(2048, mimeType as string)).not.toThrow();
      expect(shouldCompress(2048, mimeType as string)).toBe(false);
    }
  });

  test("finite threshold and media-type behavior remain unchanged", () => {
    expect(shouldCompress(1023, "application/json")).toBe(false);
    expect(shouldCompress(1024, "application/json")).toBe(true);
    expect(shouldCompress(2048, "TEXT/PLAIN; charset=utf-8")).toBe(true);
    expect(shouldCompress(2048, "image/png")).toBe(false);
    expect(shouldCompress(2048)).toBe(true);
  });
});
