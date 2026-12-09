import { test } from "node:test";
import assert from "node:assert/strict";
import { CHAINS, COINS } from "../src/chains";
import { Readers } from "../src/readers";
import { quiet } from "./helpers";

const ADDR = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94";
const TON = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY";
const TON_RAW = "0:335996BA9CCE6625EBFDD7019CED50927C1A08B1846A289A55EFC37C01D77DF9";
const MASTER_RAW = "0:B113A994B5024A16719F69139328EB759596C38A25F59028B146FECDC3621DFE";
const JW = "0:6EFB0BD604FA338AD3293BDC43BE2D7F9DF0B89DE6F08FCD5FEB99849DA6A9D9";

function readers(routes: Record<string, any>, keys: Record<string, string> = {}) {
  const calls: [string, any, any][] = [];
  const json = async (url: string, body?: any, headers?: any) => {
    calls.push([url, body, headers]);
    for (const [key, value] of Object.entries(routes)) {
      if (url.includes(key)) {
        const result = typeof value === "function" ? value(url, body) : value;
        if (result instanceof Error) throw result;
        return result;
      }
    }
    throw new Error(`unexpected request ${url}`);
  };
  const text = async (url: string) => String(await json(url));
  return { r: new Readers(keys, json, text, () => 2_000_000_000, quiet), calls };
}

test("evm token balance at confirmations", async () => {
  const { r, calls } = readers({
    "bsc-dataseed": (_: string, body: any) => {
      if (body.method === "eth_blockNumber") return { result: "0x3e8" };
      assert.equal(body.params[0].data, "0x70a08231" + ADDR.slice(2).toLowerCase().padStart(64, "0"));
      return { result: body.params[1] === "latest" ? "0x7" : "0x5" };
    },
  });
  const seen = await r.read(CHAINS.bsc, COINS.usdtbep, ADDR);
  assert.deepEqual([seen.total, seen.confirmed], [7n, 5n]);
  assert.ok(calls.some(([, b]) => b?.params?.[1] === "0x" + (1000 - 15 + 1).toString(16)));
});

test("evm falls back to the next endpoint and uses confirm_tag", async () => {
  const { r } = readers({ "base-rpc.publicnode.com": new Error("down"), "mainnet.base.org": (_: string, b: any) => ({ result: b.params[1] === "latest" ? "0x9" : "0x4" }) });
  const seen = await r.read({ ...CHAINS.base, confirm_tag: "safe" }, COINS.ethbase, ADDR);
  assert.deepEqual([seen.total, seen.confirmed], [9n, 4n]);
});

test("esplora counts confirmations", async () => {
  const txs = [
    { txid: "a", vout: [{ scriptpubkey_address: "bc1qx", value: 1000 }], status: { confirmed: true, block_height: 100 } },
    { txid: "b", vout: [{ scriptpubkey_address: "bc1qx", value: 500 }, { scriptpubkey_address: "o", value: 9 }], status: { confirmed: false } },
    { txid: "c", vout: [{ scriptpubkey_address: "o", value: 7 }], status: { confirmed: true, block_height: 99 } },
  ];
  const { r } = readers({ "/address/bc1qx/txs": txs, "/blocks/tip/height": 100 });
  const seen = await r.read(CHAINS.btc, COINS.btc, "bc1qx");
  assert.deepEqual([seen.total, seen.confirmed, seen.txids], [1500n, 1000n, ["a", "b"]]);
});

test("tron token, trx and api key header", async () => {
  const { r, calls } = readers({
    triggerconstantcontract: (url: string, body: any) => {
      assert.equal(body.contract_address, COINS.usdttrc.contract);
      return { result: { result: true }, constant_result: [(url.includes("/wallet/") ? 30 : 20).toString(16).padStart(64, "0")] };
    },
    "/wallet/getaccount": { balance: 70 },
    "/walletsolidity/getaccount": {},
  }, { trongrid: "secret" });
  const usdt = await r.read(CHAINS.tron, COINS.usdttrc, "TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH");
  assert.deepEqual([usdt.total, usdt.confirmed], [30n, 20n]);
  const trx = await r.read({ ...CHAINS.tron, endpoints: ["https://api.trongrid.io"] }, COINS.trx, "TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH");
  assert.deepEqual([trx.total, trx.confirmed], [70n, 0n]);
  assert.deepEqual(calls[calls.length - 1][2], { "TRON-PRO-API-KEY": "secret" });
  assert.deepEqual(calls[0][2], {});
});

const tonTx = (hash: string, comment: string, value: number, extra: any = {}) => ({
  hash, now: extra.now ?? 2_000_000_000, finality: extra.finality ?? "finalized", emulated: false,
  description: extra.description ?? { aborted: false },
  in_msg: { source: "0:AA", value: String(value), bounced: false, bounce: false, message_content: { decoded: { "@type": "text_comment", comment } }, ...extra.msg },
});

test("ton comments, spam and bounces", async () => {
  const txs = [
    tonTx("ok", "#12345678", 2_000_000_000),
    tonTx("spam", "12345678", 1),
    tonTx("pending", "12345678", 5, { finality: "pending" }),
    tonTx("other", "87654321", 9_000_000_000),
    tonTx("bounced", "12345678", 9, { msg: { bounced: true } }),
    tonTx("bounced back", "12345678", 9, { msg: { bounce: true }, description: { aborted: true } }),
    tonTx("outgoing", "12345678", 9, { msg: { source: null } }),
    tonTx("old", "12345678", 9, { now: 1_000_000_000 }),
    tonTx("binary", "12345678", 9, { msg: { message_content: { decoded: { "@type": "binary_comment" } } } }),
  ];
  const { r, calls } = readers({ "/transactions?": { transactions: txs } });
  const seen = await r.read(CHAINS.ton, COINS.ton, TON, "12345678", 1_999_999_000);
  assert.deepEqual([seen.total, seen.confirmed, seen.txids], [2_000_000_006n, 2_000_000_001n, ["ok", "spam", "pending"]]);
  await r.read(CHAINS.ton, COINS.ton, TON, "87654321", 0);
  assert.equal(calls.length, 1);
});

const jettonTx = (hash: string, comment: string, amount: number, extra: any = {}) => ({
  hash, now: 2_000_000_000, finality: "finalized", emulated: false,
  description: { aborted: extra.aborted ?? false, compute_ph: { success: extra.success ?? true } },
  in_msg: { source: "0:BB", opcode: extra.opcode ?? "0x178d4519", bounced: false, message_content: { decoded: {
    "@type": "jetton_internal_transfer", amount: { "@type": "var_uint", value: String(amount) },
    forward_payload: { "@type": "second_from_either", value: { "@type": "text_comment", text: comment } } } } },
});

test("ton jetton reads the canonical wallet only", async () => {
  const { r } = readers({
    "/jetton/masters": { jetton_masters: [{ address: MASTER_RAW, jetton_wallet_code_hash: "GOOD" }] },
    "/jetton/wallets": { jetton_wallets: [
      { address: JW, owner: TON_RAW, jetton: MASTER_RAW, code_hash: "GOOD" },
      { address: "0:FAKE", owner: TON_RAW, jetton: MASTER_RAW, code_hash: "EVIL" },
    ] },
    "/transactions?": (url: string) => {
      assert.ok(url.includes("account=" + encodeURIComponent(JW)));
      return { transactions: [
        jettonTx("ok", "12345678", 4_000_000),
        jettonTx("aborted", "12345678", 9_000_000, { aborted: true }),
        jettonTx("failed", "12345678", 9_000_000, { success: false }),
        jettonTx("wrong op", "12345678", 9_000_000, { opcode: "0x7362d09c" }),
        jettonTx("other memo", "11111111", 9_000_000),
      ] };
    },
  });
  const seen = await r.read(CHAINS.ton, COINS.usdtton, TON, "12345678", 0);
  assert.deepEqual([seen.total, seen.confirmed, seen.txids], [4_000_000n, 4_000_000n, ["ok"]]);
});

test("a rate-limited endpoint is retried once", async () => {
  let calls = 0;
  const pauses: number[] = [];
  const json = async () => {
    calls++;
    if (calls === 1) throw new Error("HTTP 429 from base-rpc.publicnode.com");
    return { result: "0x3" };
  };
  const r = new Readers({}, json, async () => "", () => 0, quiet, async (s) => void pauses.push(s));
  const seen = await r.read({ ...CHAINS.base, confirm_tag: "safe" }, COINS.ethbase, ADDR);
  assert.deepEqual([seen.total, pauses], [3n, [1.5]]);
});

test("prices fall back, cache and refuse zero", async () => {
  const { Rates } = require("../src/rates");
  const calls: string[] = [];
  let now = 0;
  const fetch = async (url: string) => {
    calls.push(url);
    if (url.includes("coinbase")) throw new Error("down");
    if (url.includes("coingecko")) return { "the-open-network": { usd: 0.75 } };
    throw new Error(url);
  };
  const rates = new Rates(fetch, () => now, quiet);
  assert.equal(await rates.usd(COINS.ton), "0.75");
  assert.equal(await rates.usd(COINS.ton), "0.75");
  assert.equal(calls.length, 2);
  now = 61;
  await rates.usd(COINS.ton);
  assert.equal(calls.length, 4);
  assert.ok(!calls.some((u) => u.includes("binance")));
  await assert.rejects(new Rates(async () => ({ mantle: { usd: 0 } }), () => 0, quiet).usd(COINS.mnt));
});
