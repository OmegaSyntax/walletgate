import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore, MongoStore, mysqlStore, Order, postgresStore, sqliteStore, Store } from "../src/store";
import { TagTaken } from "../src/errors";

const closers: (() => Promise<unknown>)[] = [];
after(() => Promise.all(closers.map((close) => close())));

const makers: [string, () => Promise<Store | null>][] = [
  ["memory", async () => new MemoryStore()],
  ["sqlite", async () => {
    try {
      return sqliteStore(join(mkdtempSync(join(tmpdir(), "walletgate-")), "store.db"));
    } catch {
      return null;
    }
  }],
  ["postgres", async () => {
    if (!process.env.WALLETGATE_TEST_POSTGRES) return null;
    const { Pool } = require("pg");
    const pool = new Pool({ connectionString: process.env.WALLETGATE_TEST_POSTGRES });
    closers.push(() => pool.end());
    return postgresStore(pool, `n${Date.now()}_`);
  }],
  ["mysql", async () => {
    if (!process.env.WALLETGATE_TEST_MYSQL) return null;
    const pool = require("mysql2/promise").createPool(process.env.WALLETGATE_TEST_MYSQL);
    closers.push(() => pool.end());
    return mysqlStore(pool, `n${Date.now()}_`);
  }],
  ["mongo", async () => {
    if (!process.env.WALLETGATE_TEST_MONGO) return null;
    const { MongoClient } = require("mongodb");
    const client = new MongoClient(process.env.WALLETGATE_TEST_MONGO);
    await client.connect();
    closers.push(() => client.close());
    return new MongoStore(client.db("walletgate_test"), `n${Date.now()}_`);
  }],
];

const hex = (i: number) => i.toString(16).padStart(24, "0");
const order = (i: number, fields: Partial<Order> = {}): Order => ({
  id: hex(i), customer_id: "c", ref: "r", usd: "4", coin: "ton", network: "ton", family: "ton", account: "acc", index: 0, address: "UQ",
  memo: String(10000000 + i), reference: null, amount: "4.00", units: "4" + "0".repeat(30), rate: null, status: "waiting", received: "0",
  txids: [], late: false, review_reason: null, created_at: 100 + i, updated_at: 100 + i, expires_at: 1000, seen_at: null, paid_at: null,
  checked_at: null, ...fields,
});

for (const [name, make] of makers) {
  test(`store contract: ${name}`, async (t) => {
    const store = await make();
    if (!store) return t.skip("not configured");
    await store.insert(order(1, { txids: ["a", "b"] }));
    const got = (await store.get(hex(1)))!;
    assert.equal(got.units, "4" + "0".repeat(30));
    assert.deepEqual(got.txids, ["a", "b"]);
    assert.equal(got.late, false);
    assert.equal(got.index, 0);
    assert.equal(await store.get(hex(99)), null);

    await assert.rejects(store.insert(order(2, { memo: "10000001" })), TagTaken);
    await store.insert(order(3, { memo: "10000001", network: "other" }));
    await store.insert(order(4, { memo: null, network: "bsc" }));
    await store.insert(order(5, { memo: null, network: "bsc" }));

    assert.equal(await store.move(hex(1), ["confirming"], "paid"), null);
    const moved = (await store.move(hex(1), ["waiting", "confirming"], "paid", { paid_at: 5, late: true }))!;
    assert.equal(moved.status, "paid");
    assert.equal(moved.paid_at, 5);
    assert.equal(moved.late, true);
    assert.equal(await store.move(hex(1), ["waiting", "confirming"], "paid"), null);

    await store.insert(order(6, { status: "expired", expires_at: 500 }));
    await store.insert(order(7, { status: "cancelled", expires_at: 50 }));
    await store.insert(order(8, { status: "done", customer_id: "d" }));
    assert.deepEqual((await store.due()).map((o) => o.id).sort(), [hex(3), hex(4), hex(5)].sort());
    assert.deepEqual((await store.due(100)).map((o) => o.id).sort(), [hex(3), hex(4), hex(5), hex(6)].sort());
    assert.equal((await store.openOrder("c"))!.id, hex(5));
    assert.equal(await store.openOrder("nobody"), null);
    assert.equal(await store.countSince("c", 104), 3);
    assert.deepEqual((await store.find(["done", "expired"], null, 10)).map((o) => o.id), [hex(8), hex(6)]);
    assert.deepEqual((await store.find(null, "bsc", 1)).map((o) => o.id), [hex(5)]);
    await store.update(hex(3), { received: "7", txids: ["x"] });
    assert.equal((await store.get(hex(3)))!.received, "7");

    const values = await Promise.all(Array.from({ length: 50 }, () => store.nextIndex("evm", "acc")));
    assert.deepEqual(values.sort((a, b) => a - b), Array.from({ length: 50 }, (_, i) => i + 1));
    assert.equal(await store.nextIndex("evm", "other"), 1);
  });
}
