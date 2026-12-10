import { ChainError, Gateway, LimitError, OrderError, PriceError, SqlStore } from "../../../node/src/index";
import type { SqlDriver } from "../../../node/src/index";

interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  [setting: string]: any;
}

export const PRODUCTS: Record<string, { name: string; usd: string; text: string }> = {
  coffee: { name: "Coffee", usd: "1", text: "A coffee for the developer." },
  stickers: { name: "Sticker pack", usd: "3", text: "A pack of walletgate stickers (imaginary)." },
  ebook: { name: "E-book", usd: "5", text: "Crypto payments without a middleman (imaginary)." },
};

const FIRST_INDEX = 1_000_000;
const KEYS = ["btc", "ltc", "doge", "bch", "zec", "evm", "tron"];
const ADDRESSES = ["ton", "solana"];

function d1Driver(db: D1Database): SqlDriver {
  return {
    dialect: "sqlite",
    async query(sql, params = []) {
      const statement = db.prepare(sql).bind(...params.map((v) => (v === undefined ? null : v)));
      if (/^\s*(SELECT|INSERT .* RETURNING)/i.test(sql)) return { rows: (await statement.all()).results, changes: 0 };
      return { rows: [], changes: (await statement.run()).meta.changes };
    },
    async nextIndex(key, table) {
      const row = await db
        .prepare(`INSERT INTO ${table} (id, next) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET next = next + 1 RETURNING next`)
        .bind(key, FIRST_INDEX)
        .first<{ next: number }>();
      return Number(row!.next);
    },
  };
}

let gateway: Gateway | null = null;

function gatewayFor(env: Env): Gateway {
  if (!gateway) {
    gateway = new Gateway({
      keys: Object.fromEntries(KEYS.map((f) => [f, env[`WALLETGATE_${f.toUpperCase()}_KEY`]])),
      addresses: Object.fromEntries(ADDRESSES.map((f) => [f, env[`WALLETGATE_${f.toUpperCase()}_ADDRESS`]])),
      store: new SqlStore(d1Driver(env.DB), "demo_"),
      endpoints: env.WALLETGATE_SOLANA_API ? { solana: env.WALLETGATE_SOLANA_API } : {},
      orderMinutes: 60,
      logger: { warn: (...a: unknown[]) => console.warn(...a), info() {}, error: (...a: unknown[]) => console.error(...a) },
    });
  }
  return gateway;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });

async function customerOf(request: Request): Promise<string> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "local";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`walletgate-demo:${ip}`));
  return [...new Uint8Array(digest)].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function publicView(order: Record<string, unknown> | null) {
  if (!order) return null;
  const { customer_id, account, ...rest } = order;
  return rest;
}

async function api(request: Request, env: Env, path: string): Promise<Response> {
  const gw = gatewayFor(env);
  if (path === "/api/config" && request.method === "GET") {
    return json({ products: PRODUCTS, chains: gw.listChains() });
  }
  if (path === "/api/orders" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as { product?: string; coin?: string };
    const product = PRODUCTS[String(body.product)];
    if (!product || !Object.prototype.hasOwnProperty.call(PRODUCTS, String(body.product))) return json({ error: "unknown product" }, 400);
    const order = await gw.createOrder({ usd: product.usd, coin: String(body.coin), ref: `demo:${body.product}`, customerId: await customerOf(request) });
    return json(publicView(order as any));
  }
  const found = /^\/api\/orders\/([0-9a-f]{24})$/.exec(path);
  if (found && request.method === "GET") {
    const order = await gw.checkOrder(found[1]);
    return order ? json(publicView(order as any)) : json({ error: "no such order" }, 404);
  }
  return json({ error: "not found" }, 404);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (!path.startsWith("/api/")) return env.ASSETS.fetch(request);
    try {
      return await api(request, env, path);
    } catch (e) {
      const message = (e as Error).message ?? String(e);
      if (e instanceof OrderError || e instanceof LimitError) return json({ error: message }, 400);
      if (e instanceof ChainError || e instanceof PriceError) return json({ error: message }, 503);
      console.error(e);
      return json({ error: "something went wrong, try again" }, 500);
    }
  },
};
