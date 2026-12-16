import { randomBytes, randomInt } from "node:crypto";
import * as amounts from "./amounts";
import { Chain, CHAINS, Coin, COINS, DEFAULT_ORDER, FAMILIES, memoKindOf, modelOf } from "./chains";
import { ChainError, ConfigError, LimitError, OrderError, PriceError, WalletgateError, TagTaken } from "./errors";
import { b58encode } from "./crypto";
import { Account, AccountKey, ensureSelftest, SolanaAddress, TonAddress } from "./keys";
import { PriceSource, Rates } from "./rates";
import { Logger, Readers, Seen } from "./readers";
import {
  ACTIVE, APPROVED, CANCELLED, CONFIRMING, DONE, EXPIRED, LAPSED, openStore, Order, PAID, REJECTED, REVIEW, Store, WAITING,
} from "./store";

export const CHECK_EVERY = 30;
export const LATE_EVERY = 10;
export const LATE_WINDOW = 3 * 86400;
export const CONFIRM_TIMEOUT = 2 * 86400;
export const MAX_ORDERS_PER_DAY = 10;
export const MANUAL_CHECK_GAP = 10;
export const SCAN_LIMIT = 100;
const REUSE_MIN_LEFT = 600;
const ORDER_ID = /^[0-9a-f]{24}$/;
export const EVENTS = ["detected", "partial", "paid", "expired", "review"] as const;
export type EventName = (typeof EVENTS)[number];

export interface OrderView extends Order {
  symbol: string;
  chain_name: string;
  decimals: number;
  stable: boolean;
  memo_kind: string;
  payment_uri: string;
  wallet_url: string;
  explorer_url: string;
  received_amount: string;
  remaining: string;
  eta: string;
  check_error?: string;
}

export type Handler = (order: OrderView) => unknown | Promise<unknown>;

export interface ChainReader {
  read(chain: Chain, coin: Coin, address: string, memo?: string | null, since?: number, reference?: string | null): Promise<Seen>;
}

export interface GatewayConfig {
  keys?: Record<string, string | undefined>;
  addresses?: Record<string, string | undefined>;
  store?: string | Store | null;
  endpoints?: Record<string, string | string[]>;
  apiKeys?: Record<string, string | undefined>;
  confirmations?: Record<string, number | string>;
  orderMinutes?: number | string;
  tolerancePercent?: number | string;
  chains?: string | string[] | null;
  coins?: string | string[] | null;
  onDetected?: Handler;
  onPartial?: Handler;
  onPaid?: Handler;
  onExpired?: Handler;
  onReview?: Handler;
  readers?: ChainReader;
  rates?: PriceSource;
  clock?: () => number;
  logger?: Logger;
}

const split = (v: string | string[] | null | undefined): string[] | null =>
  v == null ? null : typeof v === "string" ? v.replace(/,/g, " ").split(/\s+/).filter(Boolean) : v.map(String);

export class Gateway {
  readonly accounts: Record<string, Account> = {};
  readonly allChains: Record<string, Chain> = {};
  readonly chains: Record<string, Chain> = {};
  readonly coins: Record<string, Coin> = {};
  readonly store: Store;
  readonly readers: ChainReader;
  readonly rates: PriceSource;
  readonly orderMinutes: number;
  readonly toleranceBp: number;
  readonly clock: () => number;
  private log: Logger;
  private handlers: Record<EventName, Handler[]> = { detected: [], partial: [], paid: [], expired: [], review: [] };
  private queue: Promise<unknown> = Promise.resolve();
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(config: GatewayConfig = {}) {
    try {
      ensureSelftest();
    } catch (e) {
      throw new ConfigError(`address self-test failed, refusing to run: ${(e as Error).message}`);
    }
    const errors: string[] = [];
    this.clock = config.clock ?? (() => Math.floor(Date.now() / 1000));
    this.log = config.logger ?? console;
    const modelA = Object.keys(FAMILIES).filter((f) => FAMILIES[f].model === "A");
    for (const [family, text] of Object.entries(config.keys ?? {})) {
      if (!text) continue;
      if (!FAMILIES[family]) errors.push(`keys: unknown family ${JSON.stringify(family)}, use some of: ${modelA.join(", ")}`);
      else if (FAMILIES[family].model !== "A") errors.push(`keys: ${family} takes an address, put it in addresses`);
      else {
        try {
          this.accounts[family] = new AccountKey(text, family);
        } catch (e) {
          errors.push(`${FAMILIES[family].env}: ${(e as Error).message}`);
        }
      }
    }
    for (const [family, text] of Object.entries(config.addresses ?? {})) {
      if (!text) continue;
      if (!FAMILIES[family] || FAMILIES[family].model !== "B") {
        errors.push(`addresses: unknown tag chain ${JSON.stringify(family)}`);
        continue;
      }
      try {
        this.accounts[family] = FAMILIES[family].kind === "solana" ? new SolanaAddress(text) : new TonAddress(text);
      } catch (e) {
        errors.push(`${FAMILIES[family].env}: ${(e as Error).message}`);
      }
    }
    const apiKeys = Object.fromEntries(Object.entries(config.apiKeys ?? {}).filter(([, v]) => v)) as Record<string, string>;
    const endpoints = Object.fromEntries(Object.entries(config.endpoints ?? {}).filter(([, v]) => v && v.length).map(([k, v]) => [k, split(v)!]));
    const confirmations = config.confirmations ?? {};
    for (const chain of Object.values(CHAINS)) {
      const copy: Chain = { ...chain, endpoints: [...chain.endpoints] };
      if (endpoints[chain.id]) copy.endpoints = endpoints[chain.id];
      else if (chain.keyed_endpoint && chain.api_key && apiKeys[chain.api_key]) {
        copy.endpoints = [chain.keyed_endpoint, ...chain.endpoints.filter((e) => e !== chain.keyed_endpoint)];
      }
      if (chain.id in confirmations) {
        const n = Number(confirmations[chain.id]);
        if (!Number.isInteger(n)) errors.push(`confirmations for ${chain.id} must be a whole number`);
        else copy.confirmations = Math.max(0, n);
      }
      this.allChains[chain.id] = copy;
    }
    for (const name of [...Object.keys(endpoints), ...Object.keys(confirmations)]) {
      if (!CHAINS[name]) errors.push(`unknown chain ${JSON.stringify(name)} in endpoints/confirmations`);
    }
    const order = split(config.chains ?? null) ?? DEFAULT_ORDER;
    for (const id of order) if (!CHAINS[id]) errors.push(`chains: unknown chain ${JSON.stringify(id)}, use some of: ${DEFAULT_ORDER.join(" ")}`);
    const wanted = split(config.coins ?? null);
    for (const id of wanted ?? []) if (!COINS[id]) errors.push(`coins: unknown coin ${JSON.stringify(id)}, use some of: ${Object.keys(COINS).join(" ")}`);
    this.orderMinutes = Number(config.orderMinutes ?? 120);
    if (!Number.isInteger(this.orderMinutes) || this.orderMinutes < 5 || this.orderMinutes > 10080) {
      errors.push("orderMinutes must be a whole number from 5 to 10080");
    }
    let bp = 0;
    try {
      bp = amounts.toleranceBp(config.tolerancePercent ?? "1");
    } catch {
      errors.push("tolerancePercent must be a number such as 1 or 0.5");
    }
    this.toleranceBp = bp;
    if (errors.length) throw new ConfigError("walletgate setup problem:\n" + errors.map((e) => `- ${e}`).join("\n"));

    for (const id of [...new Set(order)]) {
      if (!CHAINS[id] || !this.accounts[CHAINS[id].family]) continue;
      const coins = Object.values(COINS).filter((c) => c.chain === id && (!wanted || wanted.includes(c.id)));
      if (!coins.length) continue;
      this.chains[id] = this.allChains[id];
      for (const coin of coins) this.coins[coin.id] = coin;
    }
    this.store = openStore(config.store);
    this.readers = config.readers ?? new Readers(apiKeys, undefined, undefined, this.clock, this.log);
    this.rates = config.rates ?? new Rates(undefined, this.clock, this.log);
    const given: [EventName, Handler | undefined][] = [
      ["detected", config.onDetected], ["partial", config.onPartial], ["paid", config.onPaid], ["expired", config.onExpired], ["review", config.onReview],
    ];
    for (const [event, handler] of given) if (handler) this.handlers[event].push(handler);
  }

  static fromEnv(env: Record<string, string | undefined> = process.env, overrides: GatewayConfig = {}): Gateway {
    const pick = (model: "A" | "B") =>
      Object.fromEntries(Object.entries(FAMILIES).filter(([, s]) => s.model === model && env[s.env]).map(([f, s]) => [f, env[s.env]]));
    const perChain = (suffix: string) =>
      Object.fromEntries(Object.keys(CHAINS).filter((c) => env[`WALLETGATE_${c.toUpperCase()}_${suffix}`]).map((c) => [c, env[`WALLETGATE_${c.toUpperCase()}_${suffix}`]!]));
    return new Gateway({
      keys: pick("A"),
      addresses: pick("B"),
      endpoints: perChain("API"),
      confirmations: perChain("CONFIRMATIONS"),
      apiKeys: { trongrid: env.WALLETGATE_TRONGRID_API_KEY, toncenter: env.WALLETGATE_TONCENTER_API_KEY },
      chains: env.WALLETGATE_CHAINS || null,
      coins: env.WALLETGATE_COINS || null,
      orderMinutes: env.WALLETGATE_ORDER_MINUTES || 120,
      tolerancePercent: env.WALLETGATE_TOLERANCE_PERCENT || "1",
      store: env.WALLETGATE_STORE || null,
      ...overrides,
    });
  }

  on(event: EventName, handler: Handler): this {
    if (!EVENTS.includes(event)) throw new Error(`unknown event ${event}, use one of: ${EVENTS.join(", ")}`);
    this.handlers[event].push(handler);
    return this;
  }
  onDetected(h: Handler) { return this.on("detected", h); }
  onPartial(h: Handler) { return this.on("partial", h); }
  onPaid(h: Handler) { return this.on("paid", h); }
  onExpired(h: Handler) { return this.on("expired", h); }
  onReview(h: Handler) { return this.on("review", h); }

  get enabled(): boolean {
    return Object.keys(this.coins).length > 0;
  }

  listChains() {
    return Object.values(this.chains).map((chain) => ({
      chain: chain.id,
      name: chain.name,
      short: chain.short,
      model: modelOf(chain),
      memo_kind: memoKindOf(chain),
      eta: chain.eta,
      coins: Object.values(this.coins).filter((c) => c.chain === chain.id).map((c) => ({ id: c.id, symbol: c.symbol, name: c.name ?? c.symbol, stable: !!c.stable })),
    }));
  }

  async createOrder(input: { usd: number | string; coin: string; ref?: string; customerId?: string | number | null }): Promise<OrderView> {
    const coin = this.coins[String(input?.coin)];
    if (!coin || !Object.prototype.hasOwnProperty.call(this.coins, String(input.coin))) {
      throw new OrderError(`coin ${JSON.stringify(String(input?.coin).slice(0, 40))} is not offered`);
    }
    let usd: string;
    let value: bigint;
    let scale: number;
    try {
      usd = amounts.normalize(String(input.usd));
      [value, scale] = amounts.parse(usd);
    } catch {
      throw new OrderError("usd must be a positive number");
    }
    if (value <= 0n || value > 1_000_000n * amounts.pow10(scale)) throw new OrderError("usd must be more than 0 and at most 1000000");
    const ref = input.ref == null ? "" : String(input.ref);
    if (ref.length > 256) throw new OrderError("ref is longer than 256 characters");
    const customerId = input.customerId == null ? null : String(input.customerId);
    if (customerId !== null && customerId.length > 128) throw new OrderError("customerId is longer than 128 characters");
    const now = this.clock();

    if (customerId !== null) {
      const current = await this.store.openOrder(customerId);
      if (current && !BigInt(current.received || "0")) {
        if (current.coin === coin.id && current.ref === ref && current.usd === usd && current.expires_at > now + REUSE_MIN_LEFT) return this.view(current);
        await this.store.move(current.id, [WAITING], CANCELLED, { updated_at: now });
      }
      if ((await this.store.countSince(customerId, now - 86400)) >= MAX_ORDERS_PER_DAY) throw new LimitError("too many orders today for this customer");
    }

    const chain = this.allChains[coin.chain];
    let rate: string | null = null;
    if (!coin.stable) {
      try {
        rate = await this.rates.usd(coin);
      } catch (e) {
        throw new PriceError(`couldn't get the ${coin.symbol} price right now, try again in a minute`);
      }
    }
    const [amount, units] = amounts.orderAmount(usd, rate, coin.places, coin.decimals);
    const account = this.accounts[chain.family];
    const [index, address] = modelOf(chain) === "A" ? await this.freshAddress(chain, coin, account) : [0, account.address()];
    const order: Order = {
      id: "", customer_id: customerId, ref, usd, coin: coin.id, network: chain.id, family: chain.family, account: account.id, index, address,
      memo: null, reference: null, amount, units, rate, status: WAITING, received: "0", txids: [], late: false, review_reason: null,
      created_at: now, updated_at: now, expires_at: now + this.orderMinutes * 60, seen_at: null, paid_at: null, checked_at: null,
    };
    for (let attempt = 0; attempt < 20; attempt++) {
      order.id = randomBytes(12).toString("hex");
      if (modelOf(chain) === "B") order.memo = String(10_000_000 + randomInt(90_000_000));
      if (chain.family === "solana") order.reference = b58encode(randomBytes(32));
      try {
        await this.store.insert(order);
        return this.view(order);
      } catch (e) {
        if (!(e instanceof TagTaken)) throw e;
      }
    }
    throw new WalletgateError("couldn't pick a unique order tag, try again");
  }

  private async freshAddress(chain: Chain, coin: Coin, account: Account): Promise<[number, string]> {
    for (let i = 0; i < SCAN_LIMIT; i++) {
      const index = await this.store.nextIndex(chain.family, account.id);
      let candidate: string;
      try {
        candidate = account.address(index);
      } catch {
        continue;
      }
      let used: boolean;
      try {
        used = (await this.readers.read(chain, coin, candidate)).total > 0n;
      } catch (e) {
        throw new ChainError(`can't check ${chain.name} right now, so no address was handed out: ${(e as Error).message}`);
      }
      if (!used) return [index, candidate];
      this.log.info?.(`walletgate: ${chain.id} address #${index} already received money, skipping it`);
    }
    throw new ChainError(`no unused ${chain.name} address found in ${SCAN_LIMIT} tries`);
  }

  private async load(id: unknown): Promise<Order | null> {
    if (typeof id !== "string" || !ORDER_ID.test(id)) return null;
    return this.store.get(id);
  }

  async getOrder(id: string): Promise<OrderView | null> {
    const order = await this.load(id);
    return order ? this.view(order) : null;
  }

  async checkOrder(id: string, force = false): Promise<OrderView | null> {
    let order = await this.load(id);
    if (!order) return null;
    let error: string | null = null;
    if (ACTIVE.includes(order.status)) {
      const now = this.clock();
      if (force || now - (order.checked_at ?? 0) >= MANUAL_CHECK_GAP) {
        await this.store.update(order.id, { checked_at: now });
        try {
          await this.process(order.id);
        } catch (e) {
          error = (e as Error).message;
          this.log.warn(`walletgate: checking order ${order.id} failed: ${error}`);
        }
        order = (await this.store.get(order.id))!;
      }
    }
    const view = this.view(order);
    if (error) view.check_error = error;
    return view;
  }

  async cancelOrder(id: string, customerId?: string | number | null): Promise<boolean> {
    const order = await this.load(id);
    if (!order || (customerId != null && order.customer_id !== String(customerId))) return false;
    if (BigInt(order.received || "0")) return false;
    return (await this.store.move(order.id, [WAITING], CANCELLED, { updated_at: this.clock() })) !== null;
  }

  async checkDue(): Promise<number> {
    const passes = await this.store.nextIndex("watch", "passes");
    const lateSince = passes % LATE_EVERY === 1 ? this.clock() - LATE_WINDOW : null;
    let checked = 0;
    for (const order of await this.store.due(lateSince)) {
      try {
        await this.process(order.id);
        checked++;
      } catch (e) {
        this.log.warn(`walletgate: checking order ${order.id} failed, will retry: ${(e as Error).message}`);
      }
    }
    return checked;
  }

  async approve(id: string): Promise<OrderView | null> {
    let order = await this.load(id);
    if (!order) return null;
    order = await this.store.move(order.id, [REVIEW], APPROVED, { updated_at: this.clock() });
    if (!order) return null;
    try {
      await this.emit("paid", order, true);
    } catch (e) {
      await this.store.update(order.id, { review_reason: `approved, but the onPaid handler failed: ${(e as Error).message}` });
      throw e;
    }
    return this.view(order);
  }

  async reject(id: string): Promise<OrderView | null> {
    const order = await this.load(id);
    if (!order) return null;
    const moved = await this.store.move(order.id, [REVIEW], REJECTED, { updated_at: this.clock() });
    return moved ? this.view(moved) : null;
  }

  selfCheck() {
    return Object.entries(this.accounts).map(([family, account]) => ({
      family,
      label: account.label,
      index: 0,
      address: account.address(0),
      chains: Object.values(CHAINS).filter((c) => c.family === family).map((c) => c.id),
    }));
  }

  async exportPaid(chain: string) {
    const rows = await this.store.find(null, String(chain), 1_000_000);
    return rows
      .filter((o) => !ACTIVE.includes(o.status) && BigInt(o.received || "0") > 0n && FAMILIES[o.family]?.model === "A")
      .map((o) => ({ order_id: o.id, index: o.index, address: o.address, coin: o.coin, status: o.status, received: o.received, account: o.account }));
  }

  async findOrders(statuses: string[] | null = null, chain: string | null = null, limit = 50): Promise<OrderView[]> {
    return (await this.store.find(statuses, chain, limit)).map((o) => this.view(o));
  }

  reviews(limit = 50) {
    return this.findOrders([REVIEW], null, limit);
  }

  process(id: string): Promise<void> {
    const run = this.queue.then(() => this.processNow(id));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async processNow(id: string): Promise<void> {
    const order = await this.store.get(id);
    if (!order || (!ACTIVE.includes(order.status) && !LAPSED.includes(order.status))) return;
    const now = this.clock();
    if (LAPSED.includes(order.status) && order.expires_at <= now - LATE_WINDOW) return;
    const coin = COINS[order.coin];
    const chain = this.allChains[coin.chain];
    const seen = order.reference
      ? await this.readers.read(chain, coin, order.address, order.memo, order.created_at, order.reference)
      : await this.readers.read(chain, coin, order.address, order.memo, order.created_at);
    await this.apply(order, coin, seen, now);
  }

  private async apply(order: Order, coin: Coin, seen: Seen, now: number): Promise<void> {
    let status = order.status;
    const enough = amounts.enough(order.units, this.toleranceBp);
    const before = BigInt(order.received || "0");

    if (seen.total !== before) {
      const fields: Partial<Order> = { received: seen.total.toString(), txids: [...seen.txids], updated_at: now };
      if (seen.total && !order.seen_at) fields.seen_at = now;
      await this.store.update(order.id, fields);
      Object.assign(order, fields);
    }

    if (LAPSED.includes(status)) {
      if (!seen.total) return;
      if (seen.total < enough) return this.toReview(order, "paid after the order had expired, and less than the price", now);
      if (!coin.stable) return this.toReview(order, `paid after the order had expired, the ${coin.symbol} rate may have changed`, now);
      const moved = await this.store.move(order.id, [status], CONFIRMING, { late: true, updated_at: now });
      if (!moved) return;
      order = moved;
      status = CONFIRMING;
      if (seen.confirmed < enough) await this.emit("detected", order);
    }

    if (seen.confirmed >= enough) return this.complete(order, now);

    if (seen.total >= enough && status === WAITING) {
      const moved = await this.store.move(order.id, [WAITING], CONFIRMING, { updated_at: now });
      if (moved) await this.emit("detected", moved);
      return;
    }

    if (status === CONFIRMING) {
      if (now - (order.seen_at ?? now) > CONFIRM_TIMEOUT) await this.toReview(order, "the payment was seen but did not confirm within 2 days", now);
      return;
    }

    if (now < order.expires_at) {
      if (seen.total !== before && seen.total) await this.emit("partial", order);
      return;
    }
    if (seen.total) {
      const got = amounts.display(seen.total, coin.decimals);
      await this.toReview(order, `paid ${got} of ${order.amount} ${coin.symbol} before the order expired`, now);
    } else {
      const moved = await this.store.move(order.id, [WAITING], EXPIRED, { updated_at: now });
      if (moved) await this.emit("expired", moved);
    }
  }

  private async complete(order: Order, now: number): Promise<void> {
    const paid = await this.store.move(order.id, ACTIVE, PAID, { paid_at: now, updated_at: now });
    if (!paid) return;
    try {
      await this.emit("paid", paid, true);
    } catch (e) {
      this.log.error?.(`walletgate: onPaid handler failed for order ${paid.id}: ${(e as Error).message}`);
      const moved = await this.store.move(paid.id, [PAID], REVIEW, { review_reason: `paid, but the onPaid handler failed: ${(e as Error).message}`, updated_at: now });
      if (moved) await this.emit("review", moved);
      return;
    }
    await this.store.move(paid.id, [PAID], DONE, { updated_at: now });
  }

  private async toReview(order: Order, reason: string, now: number): Promise<void> {
    const moved = await this.store.move(order.id, [order.status], REVIEW, { review_reason: reason, updated_at: now });
    if (moved) await this.emit("review", moved);
  }

  private async emit(event: EventName, order: Order, strict = false): Promise<void> {
    const view = this.view(order);
    for (const handler of this.handlers[event]) {
      try {
        await handler(view);
      } catch (e) {
        if (strict) throw e;
        this.log.error?.(`walletgate: ${event} handler failed for order ${order.id}: ${(e as Error).message}`);
      }
    }
  }

  view(order: Order): OrderView {
    const coin = COINS[order.coin];
    const chain = this.allChains[coin.chain];
    const received = BigInt(order.received || "0");
    const values: Record<string, string> = {
      address: order.address, amount: order.amount, units: order.units, memo: encodeURIComponent(order.memo ?? ""), contract: coin.contract ?? "",
      reference: order.reference ?? "", chain_id: chain.chain_id ? String(chain.chain_id) : "",
    };
    const fill = (template: string) => template.replace(/\{(\w+)\}/g, (_, k) => values[k] ?? "");
    const link = coin.link || chain.link;
    return {
      ...order,
      txids: [...order.txids],
      symbol: coin.symbol,
      chain_name: chain.name,
      decimals: coin.decimals,
      stable: !!coin.stable,
      memo_kind: order.memo ? memoKindOf(chain) : "",
      payment_uri: fill(coin.uri || chain.uri),
      wallet_url: link ? fill(link) : "",
      explorer_url: chain.explorer.replace("{address}", order.address),
      received_amount: amounts.display(received, coin.decimals),
      remaining: order.status === WAITING && received ? amounts.remaining(order.units, received, coin.decimals, coin.places) : "",
      eta: chain.eta,
    };
  }

  start(every = CHECK_EVERY): () => void {
    if (this.running) return () => this.stop();
    this.running = true;
    const tick = async () => {
      try {
        await this.checkDue();
      } catch (e) {
        this.log.error?.(`walletgate: watcher pass failed: ${(e as Error).message}`);
      }
      if (this.running) this.timer = setTimeout(tick, every * 1000);
    };
    this.timer = setTimeout(tick, 0);
    return () => this.stop();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
