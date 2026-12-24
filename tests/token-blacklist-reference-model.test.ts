import { afterEach, describe, expect, setSystemTime, test } from "bun:test";

import { TokenBlacklist } from "../src/middleware/token-blacklist.js";

/**
 * Independent model of the in-process token revocation contract.
 *
 * The production class maintains a min-heap plus an index map for O(k log n)
 * reclamation. This model uses a plain Map and a full linear scan instead, so
 * a drift in heap ordering, index bookkeeping or capacity accounting cannot
 * silently drag the expected verdict along with it.
 *
 * No production defect is claimed: this is coverage-driven contract pinning.
 */

const MAX_REVOCATION_TTL_MS = 10 * 365 * 24 * 60 * 60 * 1000;

class ReferenceBlacklist {
  private readonly entries = new Map<string, number>();

  constructor(private readonly maxEntries = 10000) {}

  private reclaim(now: number): void {
    for (const [jti, expiresAt] of this.entries) {
      if (expiresAt <= now) this.entries.delete(jti);
    }
  }

  revoke(jti: string, expiresAt: number, now: number): void {
    if (
      !jti ||
      jti.length > 512 ||
      !Number.isSafeInteger(expiresAt) ||
      expiresAt < 0
    ) {
      throw new Error("Invalid revocation");
    }
    if (expiresAt > now + MAX_REVOCATION_TTL_MS)
      throw new Error("Invalid revocation");
    if (expiresAt <= now) return;

    this.reclaim(now);
    if (!this.entries.has(jti) && this.entries.size >= this.maxEntries) {
      throw new Error("Blacklist capacity reached");
    }
    const effective = Math.max(expiresAt, this.entries.get(jti) ?? 0);
    this.entries.set(jti, effective);
  }

  revokeJwt(jti: string, expSeconds: number, now: number): void {
    if (!Number.isSafeInteger(expSeconds))
      throw new Error("Invalid JWT expiry");
    this.revoke(jti, expSeconds * 1000, now);
  }

  isRevoked(jti: string, now: number): boolean {
    const expiresAt = this.entries.get(jti);
    if (expiresAt === undefined) return false;
    if (expiresAt <= now) {
      this.entries.delete(jti);
      return false;
    }
    return true;
  }
}

function setClock(now: number): void {
  setSystemTime(new Date(now));
}

function compareOutcome(production: () => void, reference: () => void): void {
  let prodError: string | undefined;
  let refError: string | undefined;
  try {
    production();
  } catch (error) {
    prodError = error instanceof Error ? error.message : String(error);
  }
  try {
    reference();
  } catch (error) {
    refError = error instanceof Error ? error.message : String(error);
  }
  expect(prodError).toBe(refError);
}

// Restore the real clock, not a captured timestamp: freezing Date.now() even
// at the module-load instant leaks into other test files sharing the Bun
// process and turns their real-time TTL assertions into false failures.
afterEach(() => {
  setSystemTime();
});

describe("TokenBlacklist independent reference model", () => {
  test("rejects invalid revocation inputs with the same boundary as the model", () => {
    const now = 1_700_000_000_000;
    setClock(now);
    const production = new TokenBlacklist(4);
    const reference = new ReferenceBlacklist(4);
    const cases: [string, number][] = [
      ["", now + 1000],
      ["a".repeat(512), now + 1000],
      ["a".repeat(513), now + 1000],
      ["jti", -1],
      ["jti", now + 0.5],
      ["jti", Number.MAX_SAFE_INTEGER],
      ["jti", now + MAX_REVOCATION_TTL_MS + 1],
      ["jti", now + MAX_REVOCATION_TTL_MS],
    ];
    for (const [jti, expiresAt] of cases) {
      compareOutcome(
        () => production.revoke(jti, expiresAt),
        () => reference.revoke(jti, expiresAt, now),
      );
    }
    expect(production.isRevoked("a".repeat(512))).toBe(true);
    expect(production.isRevoked(`jti:${MAX_REVOCATION_TTL_MS}`)).toBe(false);
  });

  test("non-positive remaining TTL is a no-op and does not consume capacity", () => {
    const now = 1_700_000_000_000;
    setClock(now);
    const production = new TokenBlacklist(1);
    const reference = new ReferenceBlacklist(1);
    for (const expiresAt of [0, now - 1, now]) {
      compareOutcome(
        () => production.revoke("expired", expiresAt),
        () => reference.revoke("expired", expiresAt, now),
      );
    }
    compareOutcome(
      () => production.revoke("live", now + 1000),
      () => reference.revoke("live", now + 1000, now),
    );
    expect(production.isRevoked("live")).toBe(true);
    expect(production.isRevoked("expired")).toBe(false);
  });

  test("an expired revocation is a no-op even when capacity is full", () => {
    const now = 1_700_000_000_000;
    setClock(now);
    const production = new TokenBlacklist(2);
    const reference = new ReferenceBlacklist(2);
    production.revoke("a", now + 5000);
    reference.revoke("a", now + 5000, now);
    production.revoke("b", now + 6000);
    reference.revoke("b", now + 6000, now);
    for (const expiresAt of [now, now - 1]) {
      compareOutcome(
        () => production.revoke("c", expiresAt),
        () => reference.revoke("c", expiresAt, now),
      );
    }
    expect(production.isRevoked("c")).toBe(false);
    expect(production.isRevoked("a")).toBe(true);
    expect(production.isRevoked("b")).toBe(true);
  });

  test("repeated revocation extends but never shortens the effective deadline", () => {
    const now = 1_700_000_000_000;
    setClock(now);
    const production = new TokenBlacklist(1);
    const reference = new ReferenceBlacklist(1);
    production.revoke("jti", now + 5000);
    reference.revoke("jti", now + 5000, now);
    for (const expiresAt of [now + 2000, now + 9000]) {
      compareOutcome(
        () => production.revoke("jti", expiresAt),
        () => reference.revoke("jti", expiresAt, now),
      );
    }
    setClock(now + 6000);
    expect(production.isRevoked("jti")).toBe(true);
    expect(reference.isRevoked("jti", now + 6000)).toBe(true);
    setClock(now + 9001);
    expect(production.isRevoked("jti")).toBe(false);
    expect(reference.isRevoked("jti", now + 9001)).toBe(false);
  });

  test("capacity is reclaimed on revocation, deadline expiry and lazy isRevoked", () => {
    const now = 1_700_000_000_000;
    setClock(now);
    const production = new TokenBlacklist(2);
    const reference = new ReferenceBlacklist(2);
    production.revoke("a", now + 1000);
    reference.revoke("a", now + 1000, now);
    production.revoke("b", now + 2000);
    reference.revoke("b", now + 2000, now);
    compareOutcome(
      () => production.revoke("c", now + 3000),
      () => reference.revoke("c", now + 3000, now),
    );

    setClock(now + 1001);
    // Lazy removal through isRevoked must free the slot.
    expect(production.isRevoked("a")).toBe(
      reference.isRevoked("a", now + 1001),
    );
    compareOutcome(
      () => production.revoke("c", now + 3000),
      () => reference.revoke("c", now + 3000, now + 1001),
    );

    setClock(now + 2001);
    // Eager reclamation through revoke must free both remaining slots.
    compareOutcome(
      () => production.revoke("d", now + 5000),
      () => reference.revoke("d", now + 5000, now + 2001),
    );
    expect(production.isRevoked("b")).toBe(false);
    expect(production.isRevoked("c")).toBe(
      reference.isRevoked("c", now + 2001),
    );
    expect(production.isRevoked("c")).toBe(true);
    expect(production.isRevoked("d")).toBe(true);
    setClock(now + 3001);
    expect(production.isRevoked("c")).toBe(false);
    expect(production.isRevoked("d")).toBe(true);
  });

  test("reclamation at the exact expiry instant frees capacity without lazy isRevoked", () => {
    const now = 1_700_000_000_000;
    setClock(now);
    const production = new TokenBlacklist(2);
    const reference = new ReferenceBlacklist(2);
    production.revoke("a", now + 1000);
    reference.revoke("a", now + 1000, now);
    production.revoke("b", now + 5000);
    reference.revoke("b", now + 5000, now);
    setClock(now + 1000);
    compareOutcome(
      () => production.revoke("c", now + 6000),
      () => reference.revoke("c", now + 6000, now + 1000),
    );
    expect(production.isRevoked("a")).toBe(false);
    expect(production.isRevoked("b")).toBe(true);
    expect(production.isRevoked("c")).toBe(true);
  });

  test("heap reclamation stays correct when deadlines are inserted in reverse order", () => {
    const now = 1_700_000_000_000;
    setClock(now);
    const production = new TokenBlacklist(6);
    const reference = new ReferenceBlacklist(6);
    // Descending expiry order puts the newest (latest) deadline at the heap root
    // after removals; a down-only heap fix would strand expired entries below it.
    for (let i = 0; i < 6; i += 1) {
      compareOutcome(
        () => production.revoke(`desc-${i}`, now + 6000 - i * 1000),
        () => reference.revoke(`desc-${i}`, now + 6000 - i * 1000, now),
      );
    }
    // Remove an interior entry so the heap index map has to relocate a child.
    setClock(now + 1000);
    production.isRevoked("desc-5");
    reference.isRevoked("desc-5", now + 1000);
    setClock(now + 6001);
    for (let i = 0; i < 6; i += 1) {
      expect(production.isRevoked(`desc-${i}`)).toBe(
        reference.isRevoked(`desc-${i}`, now + 6001),
      );
    }
    compareOutcome(
      () => production.revoke("after", now + 9000),
      () => reference.revoke("after", now + 9000, now + 6001),
    );
    expect(production.isRevoked("after")).toBe(true);
  });

  test("revokeJwt converts Unix seconds to milliseconds and rejects unsafe values", () => {
    const now = 1_700_000_000_000;
    setClock(now);
    const production = new TokenBlacklist(4);
    const reference = new ReferenceBlacklist(4);
    const seconds = now / 1000 + 120;
    compareOutcome(
      () => production.revokeJwt("jwt-1", seconds),
      () => reference.revokeJwt("jwt-1", seconds, now),
    );
    expect(production.isRevoked("jwt-1")).toBe(true);
    setClock(now + 120_001);
    expect(production.isRevoked("jwt-1")).toBe(false);

    for (const bad of [
      -1,
      1.5,
      Number.MAX_SAFE_INTEGER,
      Number.MAX_SAFE_INTEGER / 1000 + 1,
    ]) {
      compareOutcome(
        () => production.revokeJwt("jwt-bad", bad),
        () => reference.revokeJwt("jwt-bad", bad, now + 120_001),
      );
    }
  });

  test("agrees with the model across 240 deterministic stateful operations", () => {
    let now = 1_700_000_000_000;
    setClock(now);
    const capacity = 7;
    const production = new TokenBlacklist(capacity);
    const reference = new ReferenceBlacklist(capacity);
    const jtis = Array.from({ length: 12 }, (_, i) => `jti-${i}`);

    let seed = 0x2026_1224;
    const next = (modulus: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % modulus;
    };

    for (let step = 0; step < 240; step += 1) {
      const jti = jtis[next(jtis.length)]!;
      const op = next(10);
      if (op < 5) {
        const expiresAt = now + 1 + next(20) * 1000;
        setClock(now);
        compareOutcome(
          () => production.revoke(jti, expiresAt),
          () => reference.revoke(jti, expiresAt, now),
        );
      } else if (op < 7) {
        const expSeconds = Math.floor(now / 1000) + 1 + next(15);
        setClock(now);
        compareOutcome(
          () => production.revokeJwt(jti, expSeconds),
          () => reference.revokeJwt(jti, expSeconds, now),
        );
      } else if (op < 9) {
        expect(production.isRevoked(jti)).toBe(reference.isRevoked(jti, now));
      } else {
        now += next(4) * 1000;
        setClock(now);
      }
      for (const candidate of jtis) {
        expect(production.isRevoked(candidate)).toBe(
          reference.isRevoked(candidate, now),
        );
      }
    }
  });

  test("mocked clock does not stay frozen for later real-time TTL checks", async () => {
    const wall = Date.now();
    setClock(wall - 60_000);
    expect(Date.now()).toBe(wall - 60_000);
    setSystemTime();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(Date.now()).toBeGreaterThan(wall - 60_000);
  });
});
