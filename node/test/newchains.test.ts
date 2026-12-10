import { test } from "node:test";
import assert from "node:assert/strict";
import { CHAINS, COINS } from "../src/chains";
import { b58decode } from "../src/crypto";
import { AccountKey, SolanaAddress, solanaTokenAccount } from "../src/keys";
import { Readers, SOLANA_TOKEN_PROGRAM } from "../src/readers";
import { Clock, FakeReader, makeGateway, quiet, VECTORS } from "./helpers";

const MERCHANT = "HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk";
const USDC = COINS.usdcsol.contract!;
const REFERENCE = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const NOW = 2_000_000_000;
const ATA = VECTORS.solana.usdc_token_account;

function readers(routes: Record<string, any>) {
  const calls: [string, any][] = [];
  const json = async (url: string, body?: any) => {
    calls.push([url, body]);
    for (const [key, value] of Object.entries(routes)) {
      if (url.includes(key)) {
        const result = typeof value === "function" ? value(url, body) : value;
        if (result instanceof Error) throw result;
        return result;
      }
    }
    throw new Error(`unexpected request ${url}`);
  };
  return { r: new Readers({}, json, async (u) => String(await json(u)), () => NOW, quiet), calls };
}

test("solana addresses from the vectors", () => {
  for (const text of VECTORS.solana.good) assert.equal(new SolanaAddress(text).address(), text);
  for (const item of VECTORS.solana.bad) assert.throws(() => new SolanaAddress(item.input), Error, item.error);
});

test("solana token account is the associated one", () => {
  assert.equal(solanaTokenAccount(MERCHANT, USDC), ATA);
});

test("single-type coins have plain labels", () => {
  const key = (f: string) => VECTORS.keys.find((k: any) => k.family === f).key;
  assert.equal(new AccountKey(key("doge"), "doge").label, "Dogecoin");
  assert.equal(new AccountKey(key("bch"), "bch").label, "Bitcoin Cash");
});

test("explorer endpoints of every kind", async () => {
  let { r } = readers({ "bitcore.io/api/DOGE": new Error("down"), "blockcypher.com": { balance: 500, unconfirmed_balance: 250 } });
  assert.deepEqual(await r.read(CHAINS.doge, COINS.doge, "D1"), { total: 750n, confirmed: 500n, txids: [] });
  ({ r } = readers({ "dogechain.info": { success: 1, confirmed: "1.5", unconfirmed: "-0.2" } }));
  const doge = { ...CHAINS.doge, endpoints: ["dogechain:https://dogechain.info/api/v1"] };
  assert.deepEqual(await r.read(doge, COINS.doge, "D1"), { total: 150_000_000n, confirmed: 150_000_000n, txids: [] });
  let calls;
  ({ r, calls } = readers({ "bitcore.io/api/BCH": new Error("down"), "haskoin.com": { confirmed: 7, unconfirmed: 3 } }));
  assert.deepEqual(await r.read(CHAINS.bch, COINS.bch, "qqyx49mu0kkn9ftfj6hje6g2wfer34yfnq5tahq3q6"), { total: 10n, confirmed: 7n, txids: [] });
  assert.equal(calls.at(-1)![0], "https://api.haskoin.com/bch/address/bitcoincash:qqyx49mu0kkn9ftfj6hje6g2wfer34yfnq5tahq3q6/balance");
  ({ r } = readers({ "3xpl.com": { data: { balances: { "zcash-main": { zcash: { balance: "12345" } } } } } }));
  assert.deepEqual(await r.read(CHAINS.zec, COINS.zec, "t1"), { total: 12345n, confirmed: 12345n, txids: [] });
});

function tokenTx(delta: number, opts: { mint?: string; keys?: string[]; memo?: string; err?: unknown } = {}) {
  const mint = opts.mint ?? USDC;
  const instructions: any[] = [{ program: "spl-token", parsed: { type: "transferChecked" } }];
  if (opts.memo) instructions.push({ program: "spl-memo", parsed: opts.memo });
  const balance = (amount: number) => [{ accountIndex: 1, mint, owner: MERCHANT, programId: SOLANA_TOKEN_PROGRAM, uiTokenAmount: { amount: String(amount) } }];
  return {
    transaction: { message: { accountKeys: ["Payer", ATA, ...(opts.keys ?? [])].map((pubkey) => ({ pubkey })), instructions } },
    meta: { err: opts.err ?? null, preTokenBalances: balance(1000), postTokenBalances: balance(1000 + delta) },
  };
}

function solanaRpc(signatures: Record<string, any[]>, txs: Record<string, any>) {
  return (_: string, body: any) => {
    if (body.method === "getSignaturesForAddress") return { result: signatures[body.params[0]] ?? [] };
    if (body.method === "getTransaction") return { result: txs[body.params[0]] ?? null };
    throw new Error(body.method);
  };
}

test("solana tokens match by reference or memo only", async () => {
  const sig = (signature: string, extra: any = {}) => ({ signature, blockTime: NOW, err: null, confirmationStatus: "finalized", ...extra });
  const signatures = { [ATA]: [sig("s1"), sig("s2", { blockTime: null, confirmationStatus: "confirmed" }), sig("s3"),
    sig("s4", { err: { InstructionError: [0, "x"] } }), sig("s5", { blockTime: NOW - 10_000 }), sig("s6"), sig("s7")] };
  const txs = {
    s1: tokenTx(4_000_000, { keys: [REFERENCE] }), s2: tokenTx(1_000_000, { memo: "order 12345678" }), s3: tokenTx(9_000_000, { memo: "87654321" }),
    s4: tokenTx(9_000_000, { keys: [REFERENCE] }), s5: tokenTx(9_000_000, { keys: [REFERENCE] }),
    s6: tokenTx(9_000_000, { keys: [REFERENCE], mint: "FakeUSDCmint1111111111111111111111111111111" }), s7: tokenTx(-500, { keys: [REFERENCE] }),
  };
  const { r, calls } = readers({ "solana-rpc.publicnode.com": solanaRpc(signatures, txs) });
  const seen = await r.read(CHAINS.solana, COINS.usdcsol, MERCHANT, "12345678", NOW - 60, REFERENCE);
  assert.deepEqual(seen, { total: 5_000_000n, confirmed: 4_000_000n, txids: ["s1", "s2"] });
  assert.deepEqual(calls.filter(([, b]) => b?.method === "getSignaturesForAddress").map(([, b]) => b.params[0]), [ATA]);
});

test("solana native SOL counts the merchant balance change", async () => {
  const tx = { transaction: { message: { accountKeys: ["Payer", MERCHANT, REFERENCE].map((pubkey) => ({ pubkey })), instructions: [] } },
    meta: { err: null, preBalances: [10_000_000, 5], postBalances: [1_000_000, 8_000_005] } };
  const { r } = readers({ "solana-rpc.publicnode.com": solanaRpc({ [MERCHANT]: [{ signature: "x", blockTime: NOW, err: null, confirmationStatus: "confirmed" }] }, { x: tx }) });
  const seen = await r.read(CHAINS.solana, COINS.sol, MERCHANT, "11111111", NOW, REFERENCE);
  assert.deepEqual([seen.total, seen.confirmed], [8_000_000n, 0n]);
});

test("solana order carries a reference and a Solana Pay link", async () => {
  const reader = new FakeReader();
  const gateway = makeGateway(reader, new Clock(), { addresses: { solana: MERCHANT }, chains: "solana" });
  const order = await gateway.createOrder({ usd: 5, coin: "usdcsol", ref: "r", customerId: "7" });
  assert.equal(order.address, MERCHANT);
  assert.match(order.memo!, /^\d{8}$/);
  assert.equal(b58decode(order.reference!).length, 32);
  assert.equal(order.payment_uri, `solana:${MERCHANT}?amount=5.00&spl-token=${USDC}&reference=${order.reference}&memo=${order.memo}`);
  reader.seen = { total: 5_000_000n, confirmed: 5_000_000n, txids: [] };
  const checked = await gateway.checkOrder(order.id, true);
  assert.ok(["paid", "done"].includes(checked!.status));
  assert.equal(reader.references.at(-1), order.reference);
});

test("new EVM chains share the EVM key", () => {
  const gateway = makeGateway(new FakeReader(), new Clock(), { chains: "hyperevm monad arc robinhood" });
  assert.deepEqual(gateway.listChains().map((c: any) => c.chain), ["hyperevm", "monad", "arc", "robinhood"]);
});
