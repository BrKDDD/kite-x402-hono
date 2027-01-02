import { expect, test } from "bun:test";
import { PaymentNonceReplayGuard } from "../src/nonce-guard.js";

type Pair = readonly [string, string];
type Lease = NonNullable<ReturnType<PaymentNonceReplayGuard["reserve"]>>;
type RecordEvent = {
  kind: "record";
  pair: Pair;
  owner: number;
  state: "IN_FLIGHT" | "CONSUMED";
  deadline: number;
};
type HistoryEvent =
  | RecordEvent
  | { kind: "remove"; pair: Pair }
  | { kind: "clear" };

// 只用合成标识；两个成员分别比较，不复用生产键编码、Map或清理算法。
const pairs: readonly Pair[] = [
  ["payer-a", "nonce-a"],
  ["payer-a", "nonce-b"],
  ["payer-b", "nonce-a"],
  ["payer-b", "nonce-b"],
  ["payer:a", "nonce"],
  ["payer", "a:nonce"],
  ["payer-c", "nonce-c"],
  ["payer-d", "nonce-d"],
];
const same = (a: Pair, b: Pair) => a[0] === b[0] && a[1] === b[1];
const alias = (pair: Pair): Pair => [
  ` ${pair[0].toUpperCase()} `,
  `\t${pair[1].toUpperCase()}\t`,
];

class OwnerHistory {
  private readonly events: HistoryEvent[] = [];
  private observed = -Infinity;
  private owner = 0;
  expired = 0;

  constructor(
    readonly ttl: number,
    readonly capacity: number,
  ) {}

  private at(time: number): number {
    this.observed = Math.max(this.observed, time);
    return this.observed;
  }

  // 从不可变事件倒查当前持有者；clear与remove使更早的身份失效。
  private latest(pair: Pair): RecordEvent | undefined {
    for (let i = this.events.length - 1; i >= 0; i--) {
      const event = this.events[i]!;
      if (event.kind === "clear") return undefined;
      if (same(event.pair, pair))
        return event.kind === "record" ? event : undefined;
    }
    return undefined;
  }

  private retained(): RecordEvent[] {
    return pairs.flatMap((pair) => {
      const value = this.latest(pair);
      return value ? [value] : [];
    });
  }

  private expire(time: number): void {
    for (const entry of this.retained()) {
      if (entry.deadline <= time) {
        this.events.push({ kind: "remove", pair: entry.pair });
        this.expired++;
      }
    }
  }

  reserve(pair: Pair, time: number): number | null {
    time = this.at(time);
    // 本模型固定sweepIntervalMs=0，只验证每次收购的公开结果，不预测扫描次数。
    this.expire(time);
    if (this.latest(pair) || this.retained().length >= this.capacity)
      return null;
    const owner = ++this.owner;
    this.events.push({
      kind: "record",
      pair,
      owner,
      state: "IN_FLIGHT",
      deadline: Infinity,
    });
    return owner;
  }

  commit(pair: Pair, owner: number, time: number): "commit" | "staleCommit" {
    const entry = this.latest(pair);
    if (entry?.owner !== owner) return "staleCommit";
    this.events.push({
      ...entry,
      state: "CONSUMED",
      deadline: this.at(time) + this.ttl,
    });
    return "commit";
  }

  release(pair: Pair, owner: number) {
    const entry = this.latest(pair);
    if (entry?.owner !== owner) return "staleRelease";
    if (entry.state === "CONSUMED") return "consumedRelease";
    this.events.push({ kind: "remove", pair });
    return "release";
  }

  check(pair: Pair, time: number) {
    time = this.at(time);
    const entry = this.latest(pair);
    return entry && entry.deadline > time ? entry.state : "AVAILABLE";
  }

  size(time: number) {
    this.expire(this.at(time));
    return this.retained().length;
  }

  clear() {
    this.events.push({ kind: "clear" });
  }
}

test.each([
  { seed: 1, capacity: 1, ttl: 7 },
  { seed: 0x1a2b3c4d, capacity: 3, ttl: 11 },
  { seed: 0xdeadbeef, capacity: 5, ttl: 13 },
])("owner leases match an event history: %j", ({ seed, capacity, ttl }) => {
  const guard = new PaymentNonceReplayGuard({
    maxEntries: capacity,
    consumedTtlMs: ttl,
    inFlightTtlMs: 1,
    sweepIntervalMs: 0,
  });
  const model = new OwnerHistory(ttl, capacity);
  const owners: { pair: Pair; owner: number; lease: Lease }[] = [];
  const counts = {
    admit: 0,
    deny: 0,
    commit: 0,
    staleCommit: 0,
    release: 0,
    staleRelease: 0,
    consumedRelease: 0,
    clear: 0,
  };
  let now = 1000;
  let step = 0;
  let random = seed >>> 0;
  const next = () => {
    random ^= random << 13;
    random ^= random >>> 17;
    random ^= random << 5;
    return random >>> 0;
  };
  const inspect = () => {
    for (const pair of pairs) {
      const input = alias(pair);
      expect(
        guard.check(input[0], input[1], now),
        `seed=${seed} step=${step} pair=${pair.join("/")} now=${now}`,
      ).toBe(model.check(pair, now));
    }
    step++;
  };
  const reserve = (pair: Pair) => {
    const expected = model.reserve(pair, now);
    const input = alias(pair);
    const lease = guard.reserve(input[0], input[1], now);
    expect(lease !== null).toBe(expected !== null);
    if (expected !== null) {
      counts.admit++;
      owners.push({ pair, owner: expected, lease: lease! });
    } else counts.deny++;
    inspect();
  };
  const commit = (index: number, at = now) => {
    const owner = owners[index]!;
    counts[model.commit(owner.pair, owner.owner, at)]++;
    owner.lease.commit(at);
    inspect();
  };
  const release = (index: number) => {
    const owner = owners[index]!;
    counts[model.release(owner.pair, owner.owner)]++;
    owner.lease.release();
    inspect();
  };
  const size = () => {
    expect(guard.size(now)).toBe(model.size(now));
    inspect();
  };
  const clear = () => {
    guard.clear();
    model.clear();
    counts.clear++;
    inspect();
  };

  // 必达前缀保证拒绝、精确期限、同一持有者续期、回收及失效句柄都实际出现。
  for (let i = 0; i < capacity; i++) reserve(pairs[i]!);
  reserve(pairs[capacity]!);
  reserve(pairs[0]!);
  now += 10;
  commit(0);
  release(0);
  now += ttl;
  expect(guard.check(...pairs[0]!, now)).toBe("AVAILABLE");
  inspect();
  // check不回收记录；尚未被替换的持有者可重设已观察期限，size随后实际回收。
  commit(0);
  now += ttl;
  size();
  release(0);
  commit(0, now + 1_000_000);
  reserve(pairs[0]!);
  const replacement = owners.length - 1;
  release(replacement);
  reserve(pairs[0]!);
  release(replacement);
  commit(replacement, now + 1_000_000);
  clear();
  reserve(pairs[0]!);
  commit(owners.length - 1);

  for (let i = 0; i < 1024; i++) {
    now += [0, 0.25, 1, ttl, ttl + 1, -2, -ttl][next() % 7]!;
    const action = next() % 8;
    if (action < 3) reserve(pairs[next() % pairs.length]!);
    else if (action === 3) commit(next() % owners.length);
    else if (action === 4) release(next() % owners.length);
    else if (action === 5) size();
    else if (action === 6) clear();
    else inspect();
  }
  size();
  expect(Object.values(counts).every((count) => count > 0)).toBe(true);
  expect(model.expired).toBeGreaterThan(0);
  expect(step).toBeGreaterThan(1024);
});

test("legacy writes and release invalidate the exact owner without changing another lease", () => {
  const guard = new PaymentNonceReplayGuard({
    consumedTtlMs: 10,
    maxEntries: 2,
  });
  const old = guard.reserve("a", "nonce", 0)!;
  guard.commit("a", "nonce", 1);
  old.release();
  old.commit(1_000_000);
  const other = guard.reserve("b", "nonce", 2)!;
  other.commit(2);
  guard.release("b", "nonce");
  expect(guard.check("a", "nonce", 10)).toBe("CONSUMED");
  expect(guard.size(11)).toBe(1);
  expect(guard.check("b", "nonce", 11)).toBe("CONSUMED");
  other.commit(11);
  const released = guard.reserve("a", "nonce", 11)!;
  guard.release("a", "nonce");
  const current = guard.reserve("a", "nonce", 11)!;
  released.commit(1_000_000);
  released.release();
  expect(guard.check("a", "nonce", 20)).toBe("IN_FLIGHT");
  expect(guard.check("b", "nonce", 20)).toBe("CONSUMED");
  expect(guard.check("b", "nonce", 21)).toBe("AVAILABLE");
  guard.clear();
  const afterClear = guard.reserve("a", "nonce", 21)!;
  current.commit(1_000_000);
  current.release();
  expect(guard.acquire("a", "nonce", 21)).toBe(false);
  afterClear.commit(21);
  expect(guard.check("a", "nonce", 30)).toBe("CONSUMED");
  expect(guard.check("a", "nonce", 31)).toBe("AVAILABLE");
});
