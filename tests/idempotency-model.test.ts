import { test } from "bun:test";
import { deepStrictEqual, ok } from "node:assert/strict";
import { IdempotencyCache } from "../src/index.js";

interface Limits {
  maxKeys: number;
  maxBytes: number;
  ttlMs: number;
}
interface ResponseView {
  statusCode: number;
  headers: Record<string, string>;
  body: number[];
  cachedAt: number;
  expiresAt: number;
}
type Row =
  | { state: "pending"; fingerprint: string | undefined }
  | {
      state: "complete";
      fingerprint: string | undefined;
      order: number;
      response: ResponseView;
    };
type ResultView = { status: string; response?: ResponseView };

// 独立参考模型只做全表过滤/求和，不复制产品的堆、字节累加器或完成键索引。
class ReferenceCache {
  readonly rows = new Map<string, Row>();
  readonly seen: Record<string, number> = {};
  private sequence = 0;
  constructor(readonly limits: Limits) {}
  note(name: string) {
    this.seen[name] = (this.seen[name] ?? 0) + 1;
  }
  snapshot() {
    return {
      size: this.rows.size,
      bytes: [...this.rows.values()].reduce(
        (sum, row) =>
          sum + (row.state === "complete" ? row.response.body.length : 0),
        0,
      ),
    };
  }
  expire(now: number) {
    for (const [key, row] of this.rows) {
      if (row.state === "complete" && row.response.expiresAt <= now) {
        this.rows.delete(key);
        this.note("expired");
      }
    }
  }
  acquire(
    key: string,
    fingerprint: string | undefined,
    now: number,
  ): ResultView {
    this.expire(now);
    const row = this.rows.get(key);
    if (row) {
      if (row.fingerprint !== fingerprint) {
        this.note("conflict");
        return { status: "conflict" };
      }
      if (row.state === "pending") {
        this.note("in_flight");
        return { status: "in_flight" };
      }
      this.note("cached");
      return { status: "cached", response: structuredClone(row.response) };
    }
    if (this.rows.size === this.limits.maxKeys) {
      const completed = [...this.rows.entries()].filter(
        (entry): entry is [string, Extract<Row, { state: "complete" }>] =>
          entry[1].state === "complete",
      );
      completed.sort((a, b) => a[1].order - b[1].order);
      if (!completed[0]) {
        this.note("capacity_busy");
        return { status: "conflict" };
      }
      this.rows.delete(completed[0][0]);
      this.note("evicted");
    }
    this.rows.set(key, { state: "pending", fingerprint });
    this.note("acquired");
    return { status: "acquired" };
  }
  complete(
    key: string,
    body: Uint8Array,
    headers: Record<string, string>,
    ttl: number,
    now: number,
    status: number,
  ) {
    const previous = this.rows.get(key);
    if (!previous) {
      this.note("missing_completion");
      return;
    }
    this.expire(now);
    // 覆盖完成项以新完成时刻排序；在途项始终不因时间流逝自动释放。
    this.rows.delete(key);
    if (this.snapshot().bytes + body.length > this.limits.maxBytes) {
      this.note("budget_drop");
      return;
    }
    if (previous.state === "complete") this.note("overwritten");
    this.rows.set(key, {
      state: "complete",
      fingerprint: previous.fingerprint,
      order: ++this.sequence,
      response: {
        statusCode: status,
        headers: { ...headers },
        body: [...body],
        cachedAt: now,
        expiresAt: now + ttl,
      },
    });
    this.note("completed");
  }
  release(key: string) {
    if (this.rows.get(key)?.state === "pending") {
      this.rows.delete(key);
      this.note("released");
    }
  }
  clear() {
    this.rows.clear();
    this.note("cleared");
  }
}

function normalize(
  result: ReturnType<IdempotencyCache["acquire"]>,
): ResultView {
  if (result.status !== "cached") return { status: result.status };
  const response = result.response;
  return {
    status: "cached",
    response: {
      statusCode: response.statusCode,
      headers: Object.fromEntries(response.headers),
      body: [...response.body],
      cachedAt: response.cachedAt,
      expiresAt: response.expiresAt,
    },
  };
}

function generator(seed: number) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state >>> 0;
  };
}

test("idempotency public API matches a deterministic scan-based reference model", () => {
  const totals: Record<string, number> = {};
  const configurations: Limits[] = [
    { maxKeys: 1, maxBytes: 3, ttlMs: 5 },
    { maxKeys: 3, maxBytes: 8, ttlMs: 5 },
    { maxKeys: 7, maxBytes: 16, ttlMs: 5 },
  ];
  const seeds = [1, 0x1a2b3c4d, 0xdeadbeef];
  const keys = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];
  let actions = 0;
  for (const limits of configurations)
    for (const seed of seeds) {
      const cache = new IdempotencyCache(limits);
      const model = new ReferenceCache(limits);
      const next = generator(seed);
      let now = 1000;
      const recent: unknown[] = [];
      for (let step = 0; step < 2048; step++) {
        const operation = next() % 10;
        const key = keys[next() % keys.length]!;
        const fingerprint = [undefined, "request-a", "request-b"][next() % 3];
        const ttl = [1, 2, 5, 11][next() % 4]!;
        const length = next() % (limits.maxBytes + 5);
        const fill = next() % 251;
        recent.push({ step, operation, key, fingerprint, ttl, length, now });
        if (recent.length > 12) recent.shift();
        try {
          if (step % 127 === 126) {
            cache.clear();
            model.clear();
          } else if (operation < 4) {
            const expected = model.acquire(key, fingerprint, now);
            const actual = cache.acquire(key, ttl, now, fingerprint);
            deepStrictEqual(normalize(actual), expected);
            if (actual.status === "cached") {
              // 返回值可变，但不能改写下一次重放；这里只增加观察，不增加模型动作数。
              actual.response.body.fill(255);
              actual.response.headers[0]![1] = "mutated-returned-header";
              actual.response.expiresAt = 0;
              deepStrictEqual(
                normalize(cache.acquire(key, ttl, now, fingerprint)),
                expected,
              );
            }
          } else if (operation < 7) {
            const backing = Buffer.alloc(length + 2, fill);
            const body = backing.subarray(1, length + 1);
            const allowed = {
              "content-type": "application/test",
              "payment-response": `synthetic-cache-metadata-${fill}`,
            };
            const headers = new Headers({
              ...allowed,
              "x-not-cached": "omit-this-header",
            });
            const status = fill % 2 === 0 ? 200 : 201;
            model.complete(key, body, allowed, ttl, now, status);
            cache.complete(key, status, headers, body, ttl, now);
            // 写入后归还调用方缓冲区；偏移视图和Headers都不能被缓存借用。
            backing.fill(255);
            headers.set("content-type", "mutated-input-header");
          } else if (operation === 7) {
            model.release(key);
            cache.release(key);
          } else if (operation === 8) {
            now += fill % 9;
          } else {
            model.expire(now);
            cache.cleanExpired(now);
          }
          deepStrictEqual(
            { size: cache.size(), bytes: cache.bytes() },
            model.snapshot(),
          );
          ok(
            cache.size() <= limits.maxKeys && cache.bytes() <= limits.maxBytes,
          );
          actions++;
        } catch (error) {
          const diagnostic =
            error instanceof Error
              ? `${error.name}: ${error.message}`
              : String(error);
          throw new Error(
            `Replay seed=${seed}, limits=${JSON.stringify(limits)}, recent=${JSON.stringify(recent)}\n${diagnostic}`,
            { cause: error },
          );
        }
      }
      for (const [name, count] of Object.entries(model.seen))
        totals[name] = (totals[name] ?? 0) + count;
    }
  deepStrictEqual(actions, 18432);
  // 固定种子还必须实际到达各类状态，避免随机流变化后悄悄失去关键覆盖。
  for (const name of [
    "acquired",
    "in_flight",
    "cached",
    "conflict",
    "capacity_busy",
    "expired",
    "evicted",
    "completed",
    "overwritten",
    "budget_drop",
    "released",
    "cleared",
  ])
    ok((totals[name] ?? 0) > 0, `Missing model transition: ${name}`);
});
