import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Gateway, GatewayConfig } from "../src/gateway";
import { DATA_DIR } from "../src/chains";
import { Seen } from "../src/readers";

export const VECTORS = JSON.parse(readFileSync(join(DATA_DIR, "vectors.json"), "utf8"));
const key = (family: string, kind: string) => VECTORS.keys.find((k: any) => k.family === family && k.kind === kind).key;
export const EVM_KEY = key("evm", "evm");
export const TRON_KEY = key("tron", "tron");
export const BTC_KEY = key("btc", "p2wpkh");
export const TON_ADDRESS = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY";
export const quiet = { warn() {}, info() {}, error() {} };

export class FakeReader {
  seen: Seen = { total: 0n, confirmed: 0n, txids: [] };
  funded = new Set<string>();
  fail = false;
  calls: string[] = [];
  references: (string | null | undefined)[] = [];
  async read(chain: any, coin: any, address: string, memo?: string | null, since?: number, reference?: string | null) {
    this.calls.push(address);
    this.references.push(reference);
    if (this.fail) throw new Error("endpoint down");
    if (this.funded.has(address)) return { total: 5n, confirmed: 5n, txids: [] };
    return { ...this.seen, txids: [...this.seen.txids] };
  }
}

export class Clock {
  now = 1_000_000;
  fn = () => this.now;
}

export function makeGateway(reader: FakeReader, clock: Clock, extra: GatewayConfig = {}) {
  return new Gateway({
    keys: { evm: EVM_KEY, tron: TRON_KEY, btc: BTC_KEY },
    addresses: { ton: TON_ADDRESS },
    store: "memory:",
    readers: reader,
    rates: { usd: async () => "2" },
    clock: clock.fn,
    logger: quiet,
    ...extra,
  });
}
