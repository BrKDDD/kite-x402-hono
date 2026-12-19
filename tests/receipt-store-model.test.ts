import { test } from "bun:test";
import { deepStrictEqual, ok, throws } from "node:assert/strict";
import { ReceiptStore, type StoredReceipt } from "../src/receipt-store.js";

const RETENTION = 30;
const HASHES = Array.from({ length: 13 }, (_, i) => `0xTx${i}`);
const PAYERS = ["0xAlice", "0xBob", "0xCarol", "0xNobody"];

// 参考模型用数组全量过滤，不复制产品的最小堆、位置表或付款人索引。
class ReferenceArchive {
  rows: StoredReceipt[] = [];
  readonly seen: Record<string, number> = {};
  constructor(readonly capacity: number) {}
  note(name: string) {
    this.seen[name] = (this.seen[name] ?? 0) + 1;
  }
  expire(now: number) {
    const live = this.rows.filter((row) => now - row.timestampMs < RETENTION);
    if (live.length < this.rows.length) this.note("expired");
    this.rows = live;
  }
  save(receipt: StoredReceipt, now: number) {
    this.expire(now);
    const key = receipt.txHash.toLowerCase();
    const previous = this.rows.find((row) => row.txHash === key);
    if (previous) {
      this.note("overwritten");
      if (previous.payerAddress !== receipt.payerAddress.toLowerCase())
        this.note("payerChanged");
    }
    this.rows = this.rows.filter((row) => row.txHash !== key);
    // 已过期的同交易导入会使旧版本失效，但不能挤掉其他仍有效的记录。
    if (now - receipt.timestampMs >= RETENTION) {
      this.note("expiredImport");
      return;
    }
    if (receipt.timestampMs > now) this.note("futureImport");
    this.rows.push({
      ...receipt,
      txHash: key,
      payerAddress: receipt.payerAddress.toLowerCase(),
    });
    if (this.rows.length > this.capacity) {
      this.note("evicted");
      this.rows = this.rows.slice(-this.capacity);
    }
  }
  clear() {
    this.rows = [];
    this.note("cleared");
  }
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

for (const capacity of [1, 4, 9]) {
  for (const seed of [1, 0x1a2b3c4d, 0xdeadbeef]) {
    test(`receipt archive matches scan model: capacity=${capacity}, seed=${seed}`, () => {
      const originalNow = Date.now;
      let now = 1_000_000;
      Date.now = () => now;
      try {
        const store = new ReceiptStore({
          maxEntries: capacity,
          retentionMs: RETENTION,
        });
        const model = new ReferenceArchive(capacity);
        const next = generator(seed);
        const history: string[] = [];
        let sequence = 0;
        const context = () =>
          `capacity=${capacity}, seed=${seed}, step=${sequence}, recent=${history.join(" | ")}`;
        const check = () => {
          model.expire(now);
          deepStrictEqual(store.size(), model.rows.length, context());
          for (const hash of HASHES) {
            const expected = model.rows.find(
              (row) => row.txHash === hash.toLowerCase(),
            );
            const found = store.getByTxHash(hash.toUpperCase());
            deepStrictEqual(found, expected, context());
            if (found) {
              // 查询结果可由调用方修改；不能改写下一次读取的归档或累计量。
              found.requestId = "changed returned snapshot";
              found.amountAtomic = 0n;
              deepStrictEqual(store.getByTxHash(hash), expected, context());
            }
          }
          for (const payer of PAYERS) {
            const expected = model.rows
              .filter((row) => row.payerAddress === payer.toLowerCase())
              .sort((a, b) => b.timestampMs - a.timestampMs);
            const found = store.getByPayer(payer.toUpperCase());
            deepStrictEqual(found, expected, context());
            deepStrictEqual(
              store.getPayerVolume(payer),
              expected.reduce((sum, row) => sum + row.amountAtomic, 0n),
              context(),
            );
            if (found[0]) {
              found[0].payerAddress = "changed payer snapshot";
              found.pop();
              deepStrictEqual(store.getByPayer(payer), expected, context());
            }
          }
        };
        const action = (description: string, run: () => void) => {
          sequence++;
          history.push(`${sequence}@${now}:${description}`);
          if (history.length > 6) history.shift();
          run();
          check();
        };
        const save = (
          index: number,
          age: number,
          payer: number,
          amount = 1n,
        ) => {
          const receipt: StoredReceipt = {
            txHash: HASHES[index]!,
            requestId: `request-${sequence}`,
            payerAddress: PAYERS[payer]!,
            recipientAddress: "0xMerchant",
            amountAtomic: amount,
            network: "eip155:2368",
            timestampMs: now - age,
          };
          action(`save(${index},age=${age},payer=${payer})`, () => {
            model.save(receipt, now);
            store.saveReceipt(receipt);
            // 输入所有权也要隔离；后续操作仅应观察调用当时的值。
            receipt.requestId = "changed input";
            receipt.timestampMs = -1;
            receipt.amountAtomic = 0n;
          });
        };

        check();
        // 固定前奏确保每种容量都触发覆盖换付款人、FIFO、过期边界和清空重用。
        save(0, 0, 0, (1n << 256n) - 1n);
        save(0, 0, 1);
        for (let i = 1; i <= capacity; i++) save(i, 0, i % 3);
        action("advance to exact retention boundary", () => {
          now += RETENTION;
        });
        save(0, -20, 0);
        save(0, RETENTION, 1);
        action("clear", () => {
          store.clear();
          model.clear();
        });
        // 多节点前奏混合期限：覆盖最早与中间节点，并保留相同时间戳的记录。
        for (let i = 0; i < capacity; i++) save(i, (i % 3) * 5, i % 3);
        save(0, -20, 1);
        save(Math.min(2, capacity - 1), 25, 2);
        action("advance through mixed deadlines", () => {
          now += 10;
        });

        for (let i = 0; i < 1200; i++) {
          const choice = next() % 10;
          if (choice < 6) {
            const ages = [0, 5, 29, 30, 31, -20];
            save(
              next() % HASHES.length,
              ages[next() % ages.length]!,
              next() % 3,
              next() % 11 === 0 ? (1n << 256n) - 1n : BigInt(next() % 100),
            );
          } else if (choice < 8) {
            action("advance", () => {
              now += [0, 1, 10, 29, 30][next() % 5]!;
            });
          } else if (choice === 8) {
            action("clear", () => {
              store.clear();
              model.clear();
            });
          } else {
            // 非法写入不能覆盖已有交易或触发容量淘汰；模型保留原数据。
            action("reject invalid atomic amount", () => {
              throws(
                () =>
                  store.saveReceipt({
                    txHash: HASHES[next() % HASHES.length]!,
                    requestId: "invalid",
                    payerAddress: PAYERS[0]!,
                    recipientAddress: "0xMerchant",
                    amountAtomic: next() % 2 ? -1n : 1n << 256n,
                    network: "eip155:2368",
                    timestampMs: now,
                  }),
                /Invalid receipt/,
                context(),
              );
              model.note("rejected");
            });
          }
        }
        for (const name of [
          "overwritten",
          "payerChanged",
          "evicted",
          "expired",
          "expiredImport",
          "futureImport",
          "cleared",
          "rejected",
        ])
          ok(
            (model.seen[name] ?? 0) > 0,
            `${name} was not exercised: ${context()}`,
          );
      } finally {
        // 测试不跨异步边界，任何断言失败也必须归还全局时钟。
        Date.now = originalNow;
      }
    });
  }
}
