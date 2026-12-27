import { expect, test } from "bun:test";
import { TokenBlacklist } from "../src/middleware/token-blacklist.js";

// 本地JWT标识夹具；只验证撤销存储契约，不解析JWT或访问认证服务。
const NOW = 1_000_000;
function atClock(run: () => void) {
  const original = Date.now;
  Date.now = () => NOW;
  try {
    run();
  } finally {
    Date.now = original;
  }
}
const invalidIds: unknown[] = [
  17,
  true,
  ["token"],
  { length: 5 },
  new String("token"),
  () => "token",
  Symbol("token"),
];

test("revoke rejects non-string identifiers before they can consume capacity", () => {
  atClock(() => {
    for (const input of invalidIds) {
      const blacklist = new TokenBlacklist(1);
      expect(() => blacklist.revoke(input as string, NOW + 1000)).toThrow(
        "Invalid revocation",
      );
      // 每个失败输入后仍可撤销真实标识；拒绝不能留下无法按字符串查询的占位。
      expect(() => blacklist.revoke("valid-token", NOW + 1000)).not.toThrow();
      expect(blacklist.isRevoked("valid-token")).toBe(true);
    }
  });
});

test("revokeJwt enforces the same identifier contract without reading object fields", () => {
  atClock(() => {
    let lengthReads = 0;
    const input = {
      get length() {
        lengthReads++;
        return 5;
      },
    };
    const blacklist = new TokenBlacklist(1);
    expect(() => blacklist.revokeJwt(input as unknown as string, 2000)).toThrow(
      "Invalid revocation",
    );
    // 非字符串身份须在读取其属性前拒绝，不能调用方对象参与撤销索引。
    expect(lengthReads).toBe(0);
    blacklist.revokeJwt("valid-token", 2000);
    expect(blacklist.isRevoked("valid-token")).toBe(true);
  });
});

test("opaque string identifiers retain exact identity and the existing length bound", () => {
  atClock(() => {
    const blacklist = new TokenBlacklist(4);
    const ids = ["17", "Token", "token", "x".repeat(512)];
    for (const id of ids) blacklist.revoke(id, NOW + 1000);
    for (const id of ids) expect(blacklist.isRevoked(id)).toBe(true);
    expect(blacklist.isRevoked("TOKEN")).toBe(false);
    for (const id of ["", "x".repeat(513)])
      expect(() => blacklist.revoke(id, NOW + 1000)).toThrow(
        "Invalid revocation",
      );
    // 合法字符串仍保持原容量拒绝，不能因为本次类型修复驱逐现有撤销记录。
    expect(() => blacklist.revoke("another", NOW + 1000)).toThrow("capacity");
    for (const id of ids) expect(blacklist.isRevoked(id)).toBe(true);
  });
});
