import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Gateway } from "../src/gateway";
import { ChainError, ConfigError, LimitError, OrderError } from "../src/errors";
import { Clock, EVM_KEY, FakeReader, makeGateway, quiet, TON_ADDRESS, TRON_KEY, VECTORS } from "./helpers";

const LIFE = VECTORS.lifecycle;
const COIN_FOR: Record<string, string> = { "true:A": "usdtpol", "true:B": "usdtton", "false:A": "trx", "false:B": "ton" };

for (const model of ["A", "B"]) {
  for (const scenario of LIFE.scenarios) {
    test(`${scenario.name} (model ${model})`, async () => {
      const reader = new FakeReader();
      const clock = new Clock();
      const gateway = makeGateway(reader, clock, { orderMinutes: LIFE.order_minutes, tolerancePercent: LIFE.tolerance });
      const events: string[] = [];
      let mode = scenario.handler ?? "ok";
      gateway.onPaid(() => {
        events.push("paid");
        if (mode === "fail") throw new Error("delivery failed");
      });
      for (const name of ["detected", "partial", "expired", "review"] as const) gateway.on(name, () => void events.push(name));
      const start = clock.now;
      const order = await gateway.createOrder({ usd: 4, coin: COIN_FOR[`${scenario.stable ?? true}:${model}`], customerId: "c1" });
      await gateway.store.update(order.id, { units: LIFE.units, amount: "4.00" });
      for (const step of scenario.steps) {
        clock.now = start + step.t;
        events.length = 0;
        if (step.handler) mode = step.handler;
        const action = step.action ?? "check";
        if (action === "check") {
          reader.seen = { total: BigInt(step.total), confirmed: BigInt(step.confirmed), txids: [] };
          await gateway.process(order.id);
        } else if (action === "cancel") assert.equal(await gateway.cancelOrder(order.id, "c1"), step.result);
        else if (action === "approve") assert.equal((await gateway.approve(order.id)) !== null, step.result ?? true);
        else if (action === "reject") assert.equal((await gateway.reject(order.id)) !== null, step.result ?? true);
        const view = (await gateway.getOrder(order.id))!;
        const where = `${scenario.name} at t=${step.t}`;
        assert.equal(view.status, step.status, where);
        assert.deepEqual(events, step.events, where);
        if ("late" in step) assert.equal(view.late, step.late, where);
        if ("remaining" in step) assert.equal(view.remaining, step.remaining, where);
      }
    });
  }
}

test("order fields", async () => {
  const gateway = makeGateway(new FakeReader(), new Clock());
  const order = await gateway.createOrder({ usd: "4", coin: "usdtbep", ref: "user42:month", customerId: 42 });
  assert.equal(order.amount, "4.00");
  assert.equal(order.units, "4000000000000000000");
  assert.equal(order.index, 1);
  assert.equal(order.memo, null);
  assert.equal(order.customer_id, "42");
  assert.equal(order.explorer_url, `https://bscscan.com/address/${order.address}`);
  // EIP-681 links carry the chain id, so a wallet that scans them picks BNB Smart Chain and the token by itself.
  assert.equal(order.payment_uri,
    `ethereum:0x55d398326f99059fF775485246999027B3197955@56/transfer?address=${order.address}&uint256=4000000000000000000`);
  const bnb = await gateway.createOrder({ usd: 4, coin: "bnb", customerId: 46 });
  assert.equal(bnb.payment_uri, `ethereum:${bnb.address}@56?value=${bnb.units}`);
  const ton = await gateway.createOrder({ usd: 4, coin: "ton", customerId: 43 });
  assert.equal(ton.memo_kind, "comment");
  assert.equal(ton.memo!.length, 8);
  assert.equal(ton.amount, "2.000");
  assert.equal(ton.payment_uri, `ton://transfer/${TON_ADDRESS}?amount=2000000000&text=${ton.memo}`);
  const jetton = await gateway.createOrder({ usd: 4, coin: "usdtton", customerId: 44 });
  assert.ok(jetton.wallet_url.includes("jetton=EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs"));
  const btc = await gateway.createOrder({ usd: 4, coin: "btc", customerId: 45 });
  assert.equal(btc.payment_uri, `bitcoin:${btc.address}?amount=${btc.amount}`);
  assert.ok(btc.address.startsWith("bc1q"));
});

test("fresh addresses skip funded ones, and a dead chain refuses the order", async () => {
  const reader = new FakeReader();
  const gateway = makeGateway(reader, new Clock());
  const account = gateway.accounts.evm;
  reader.funded = new Set([account.address(1), account.address(2)]);
  assert.equal((await gateway.createOrder({ usd: 4, coin: "usdtbep" })).index, 3);
  reader.fail = true;
  await assert.rejects(gateway.createOrder({ usd: 4, coin: "usdtbep" }), ChainError);
  assert.ok((await gateway.createOrder({ usd: 4, coin: "ton" })).memo);
});

test("one open order per customer and a daily limit", async () => {
  const clock = new Clock();
  const gateway = makeGateway(new FakeReader(), clock);
  const first = await gateway.createOrder({ usd: 4, coin: "usdtbep", ref: "a", customerId: "u" });
  assert.equal((await gateway.createOrder({ usd: 4, coin: "usdtbep", ref: "a", customerId: "u" })).id, first.id);
  const second = await gateway.createOrder({ usd: 4, coin: "usdcbep", ref: "a", customerId: "u" });
  assert.notEqual(second.id, first.id);
  assert.equal((await gateway.getOrder(first.id))!.status, "cancelled");
  for (let i = 0; i < 8; i++) await gateway.createOrder({ usd: 4, coin: i % 2 ? "usdtpol" : "usdcpol", customerId: "u" });
  await assert.rejects(gateway.createOrder({ usd: 4, coin: "usdtbep", customerId: "u" }), LimitError);
  clock.now += 86401;
  await gateway.createOrder({ usd: 4, coin: "usdtbep", customerId: "u" });
});

test("untrusted input is refused", async () => {
  const gateway = makeGateway(new FakeReader(), new Clock());
  for (const usd of [0, -1, "abc", "1e9", "nan", null] as any[]) await assert.rejects(gateway.createOrder({ usd, coin: "usdtbep" }), OrderError);
  for (const coin of ["nope", "../usdtbep", null, 5, "__proto__", "constructor"] as any[]) await assert.rejects(gateway.createOrder({ usd: 4, coin }), OrderError);
  await assert.rejects(gateway.createOrder({ usd: 4, coin: "usdtbep", ref: "x".repeat(300) }), OrderError);
  for (const bad of ["", "zz", "../../etc", null, 5, "0".repeat(25)] as any[]) {
    assert.equal(await gateway.getOrder(bad), null);
    assert.equal(await gateway.checkOrder(bad), null);
  }
});

test("manual checks are throttled and report endpoint errors", async () => {
  const reader = new FakeReader();
  const clock = new Clock();
  const gateway = makeGateway(reader, clock);
  const order = await gateway.createOrder({ usd: 4, coin: "ton" });
  reader.calls.length = 0;
  await gateway.checkOrder(order.id);
  await gateway.checkOrder(order.id);
  assert.equal(reader.calls.length, 1);
  clock.now += 10;
  reader.fail = true;
  const view = (await gateway.checkOrder(order.id))!;
  assert.equal(view.status, "waiting");
  assert.ok(view.check_error!.includes("endpoint down"));
});

test("cancel only by the owner", async () => {
  const gateway = makeGateway(new FakeReader(), new Clock());
  const order = await gateway.createOrder({ usd: 4, coin: "ton", customerId: "me" });
  assert.equal(await gateway.cancelOrder(order.id, "you"), false);
  assert.equal(await gateway.cancelOrder(order.id, "me"), true);
  assert.equal(await gateway.cancelOrder(order.id, "me"), false);
});

test("checkDue watches lapsed orders every tenth pass", async () => {
  const reader = new FakeReader();
  const clock = new Clock();
  const gateway = makeGateway(reader, clock);
  const order = await gateway.createOrder({ usd: 4, coin: "usdtton" });
  clock.now += 7201;
  await gateway.checkDue();
  assert.equal((await gateway.getOrder(order.id))!.status, "expired");
  reader.seen = { total: 4_000_000n, confirmed: 4_000_000n, txids: [] };
  for (let i = 0; i < 9; i++) await gateway.checkDue();
  assert.equal((await gateway.getOrder(order.id))!.status, "expired");
  await gateway.checkDue();
  assert.equal((await gateway.getOrder(order.id))!.status, "done");
});

test("onPaid fires exactly once with concurrent watchers on one SQLite file", async (t) => {
  let sqlite = true;
  try {
    require("node:sqlite");
  } catch {
    sqlite = false;
  }
  if (!sqlite) return t.skip("no node:sqlite here");
  const file = join(mkdtempSync(join(tmpdir(), "walletgate-")), "race.db");
  const reader = new FakeReader();
  const clock = new Clock();
  const paid: string[] = [];
  const gateways = Array.from({ length: 4 }, () =>
    new Gateway({ keys: { evm: EVM_KEY }, store: `sqlite:${file}`, readers: reader, rates: { usd: async () => "2" }, clock: clock.fn, logger: quiet, onPaid: (o) => void paid.push(o.id) }));
  const ids: string[] = [];
  for (let i = 0; i < 5; i++) ids.push((await gateways[0].createOrder({ usd: 4, coin: "usdtbep" })).id);
  reader.seen = { total: 4n * 10n ** 18n, confirmed: 4n * 10n ** 18n, txids: [] };
  await Promise.all(Array.from({ length: 16 }, (_, i) => Promise.all(ids.map((id) => gateways[i % 4].process(id)))));
  assert.deepEqual([...paid].sort(), [...ids].sort());
});

test("config errors are clear", () => {
  assert.throws(() => new Gateway({ keys: { evm: "xprv9s21ZrQH143K3QTDL4LXw2F7HEK3wJUD2nW2nRk4stbPy6cq3jPPqjiChkVvvNKmPGJxWUtg6LnF5kejMRNNU3TGtRBeJgk33yuGBxrMPHi" }, store: "memory:" }),
    (e: Error) => e instanceof ConfigError && e.message.includes("WALLETGATE_EVM_KEY"));
  assert.throws(() => new Gateway({ keys: { evm: EVM_KEY }, chains: "bsc nochain", coins: "usdtbep fake", store: "memory:" }),
    (e: Error) => e.message.includes("nochain") && e.message.includes("fake"));
  assert.throws(() => new Gateway({ addresses: { ton: "EQAPFyIwffTZLTX-3G6NWyiPMCPclwOtdus0vgD_xs32eUKA" }, store: "memory:" }), ConfigError);
});

test("chain and coin selection, fromEnv", () => {
  const gateway = makeGateway(new FakeReader(), new Clock(), { chains: "ton bsc", coins: "usdtbep ton usdtpol" });
  assert.deepEqual(gateway.listChains().map((c) => c.chain), ["ton", "bsc"]);
  assert.deepEqual(gateway.listChains()[0].coins.map((c) => c.id), ["ton"]);
  const env = {
    WALLETGATE_EVM_KEY: EVM_KEY, WALLETGATE_TRON_KEY: TRON_KEY, WALLETGATE_TON_ADDRESS: TON_ADDRESS, WALLETGATE_CHAINS: "bsc,tron",
    WALLETGATE_ORDER_MINUTES: "30", WALLETGATE_TOLERANCE_PERCENT: "0.5", WALLETGATE_BSC_API: "https://a.example https://b.example",
    WALLETGATE_BSC_CONFIRMATIONS: "20", WALLETGATE_TRONGRID_API_KEY: "k", WALLETGATE_STORE: "memory:",
  };
  const fromEnv = Gateway.fromEnv(env, { logger: quiet });
  assert.deepEqual(Object.keys(fromEnv.chains), ["bsc", "tron"]);
  assert.equal(fromEnv.orderMinutes, 30);
  assert.equal(fromEnv.toleranceBp, 50);
  assert.deepEqual(fromEnv.chains.bsc.endpoints, ["https://a.example", "https://b.example"]);
  assert.equal(fromEnv.chains.bsc.confirmations, 20);
  assert.equal(fromEnv.chains.tron.endpoints[0], "https://api.trongrid.io");
});

test("selfCheck shows index 0 and exportPaid lists public data", async () => {
  const reader = new FakeReader();
  const gateway = makeGateway(reader, new Clock());
  const rows = Object.fromEntries(gateway.selfCheck().map((r) => [r.family, r.address]));
  assert.equal(rows.evm, "0x9858EfFD232B4033E47d90003D41EC34EcaEda94");
  assert.equal(rows.tron, "TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH");
  assert.equal(rows.btc, "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu");
  assert.equal(rows.ton, TON_ADDRESS);
  const paid = await gateway.createOrder({ usd: 4, coin: "usdtbep" });
  await gateway.createOrder({ usd: 4, coin: "usdtbep" });
  reader.seen = { total: 4n * 10n ** 18n, confirmed: 4n * 10n ** 18n, txids: [] };
  await gateway.process(paid.id);
  assert.deepEqual(await gateway.exportPaid("bsc"), [
    { order_id: paid.id, index: paid.index, address: paid.address, coin: "usdtbep", status: "done", received: (4n * 10n ** 18n).toString(), account: paid.account },
  ]);
});

test("start() runs the watcher in the background", async () => {
  const reader = new FakeReader();
  const gateway = makeGateway(reader, new Clock());
  let resolve!: () => void;
  const done = new Promise<void>((r) => (resolve = r));
  gateway.onPaid(() => resolve());
  await gateway.createOrder({ usd: 4, coin: "ton" });
  reader.seen = { total: 2n * 10n ** 9n, confirmed: 2n * 10n ** 9n, txids: [] };
  const stop = gateway.start(0.05);
  await done;
  stop();
});
