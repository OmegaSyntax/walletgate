import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as c from "../src/crypto";
import * as amounts from "../src/amounts";
import { AccountKey, TonAddress, selftest, tonRaw } from "../src/keys";
import { memoMatches } from "../src/readers";
import { DATA_DIR } from "../src/chains";
import { VECTORS } from "./helpers";

const ERRORS: Record<string, string> = {
  private: "PRIVATE", checksum: "checksum", prefix: "prefix", type: "address type", phrase: "recovery phrase",
  testnet: "testnet", length: "characters", workchain: "workchain",
};

test("packaged data matches spec", () => {
  const spec = join(DATA_DIR, "..", "..", "spec");
  if (!existsSync(spec)) return;
  for (const name of ["chains.json", "vectors.json"]) {
    assert.ok(readFileSync(join(DATA_DIR, name)).equals(readFileSync(join(spec, name))), `run python spec/sync.py (${name})`);
  }
});

test("hashes", () => {
  for (const item of VECTORS.hashes) {
    const data = Buffer.from(item.hex, "hex");
    if (item.fn === "keccak256") assert.equal(c.keccak256(data).toString("hex"), item.out);
    else if (item.fn === "ripemd160") {
      assert.equal(c.ripemd160Js(data).toString("hex"), item.out);
      assert.equal(c.ripemd160(data).toString("hex"), item.out);
    } else assert.equal(c.hash160(data).toString("hex"), item.out);
  }
});

test("addresses from every key type", () => {
  for (const item of VECTORS.keys) {
    const account = new AccountKey(item.key, item.family);
    assert.equal(account.kind, item.kind);
    assert.equal(account.id, item.account_id);
    for (const [index, address] of Object.entries(item.addresses)) assert.equal(account.address(Number(index)), address, `${item.family} ${item.kind} #${index}`);
  }
});

test("bad keys are refused with a clear message", () => {
  for (const item of VECTORS.bad_keys) {
    assert.throws(() => new AccountKey(item.key, item.family), (e: Error) => e.message.includes(ERRORS[item.error]), item.error);
  }
});

test("all prefixes of one key share an account id", () => {
  for (const item of VECTORS.same_account_id) {
    assert.equal(new Set(item.keys.map((k: string) => new AccountKey(k, item.family).id)).size, 1);
  }
});

test("ton addresses", () => {
  for (const item of VECTORS.ton.forms) assert.equal(tonRaw(item.friendly), item.raw);
  for (const item of VECTORS.ton.accounts) assert.equal(new TonAddress(item.input).friendly, item.show);
  for (const item of VECTORS.ton.bad) assert.throws(() => new TonAddress(item.input), (e: Error) => e.message.includes(ERRORS[item.error]), item.error);
});

test("selftest", () => selftest());

test("amounts", () => {
  for (const item of VECTORS.amounts) {
    assert.deepEqual(amounts.orderAmount(item.usd, item.rate, item.places, item.decimals), [item.amount, item.units], JSON.stringify(item));
  }
  for (const item of VECTORS.enough) assert.equal(amounts.enough(item.units, amounts.toleranceBp(item.tolerance)).toString(), item.enough);
  for (const item of VECTORS.remaining) assert.equal(amounts.remaining(item.units, item.received, item.decimals, item.places), item.remaining);
  for (const item of VECTORS.display) assert.equal(amounts.display(item.units, item.decimals), item.amount);
});

test("memo matching", () => {
  for (const item of VECTORS.memo_match) assert.equal(memoMatches(item.comment, item.memo), item.match, JSON.stringify(item));
});
