import { Coin } from "./chains";
import { normalize, parse } from "./amounts";
import { PriceError } from "./errors";
import { FetchJson, httpJson, Logger } from "./readers";

export const CACHE_SECONDS = 60;

export const SOURCES: [string, (fetch: FetchJson, ticker: string) => Promise<unknown>][] = [
  ["coinbase", async (f, t) => (await f(`https://api.coinbase.com/v2/prices/${encodeURIComponent(t)}-USD/spot`)).data.amount],
  ["coingecko", async (f, t) => (await f(`https://api.coingecko.com/api/v3/simple/price?${new URLSearchParams({ ids: t, vs_currencies: "usd" })}`))[t].usd],
  ["binance", async (f, t) => (await f(`https://api.binance.com/api/v3/ticker/price?symbol=${encodeURIComponent(t)}`)).price],
];

export interface PriceSource {
  usd(coin: Coin): Promise<string>;
}

export class Rates implements PriceSource {
  private cache = new Map<string, [string, number]>();

  constructor(
    private fetch: FetchJson = httpJson,
    private clock: () => number = () => Math.floor(Date.now() / 1000),
    private log: Logger = console,
  ) {}

  async usd(coin: Coin): Promise<string> {
    const key = JSON.stringify(Object.entries(coin.price ?? {}).sort());
    const hit = this.cache.get(key);
    if (hit && this.clock() - hit[1] < CACHE_SECONDS) return hit[0];
    for (const [name, source] of SOURCES) {
      const ticker = coin.price?.[name];
      if (!ticker) continue;
      let price: string;
      try {
        price = normalize(String(await source(this.fetch, ticker)));
      } catch (e) {
        this.log.warn(`walletgate: ${name} price for ${coin.symbol} failed: ${(e as Error).message}`);
        continue;
      }
      if (parse(price)[0] > 0n) {
        this.cache.set(key, [price, this.clock()]);
        return price;
      }
    }
    throw new PriceError(`no price feed answered for ${coin.symbol}`);
  }
}
