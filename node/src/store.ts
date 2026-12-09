import { TagTaken } from "./errors";

export const WAITING = "waiting";
export const CONFIRMING = "confirming";
export const PAID = "paid";
export const DONE = "done";
export const EXPIRED = "expired";
export const CANCELLED = "cancelled";
export const REVIEW = "review";
export const APPROVED = "approved";
export const REJECTED = "rejected";
export const ACTIVE = [WAITING, CONFIRMING];
export const LAPSED = [EXPIRED, CANCELLED];

export interface Order {
  id: string;
  customer_id: string | null;
  ref: string;
  usd: string;
  coin: string;
  network: string;
  family: string;
  account: string;
  index: number;
  address: string;
  memo: string | null;
  reference: string | null;
  amount: string;
  units: string;
  rate: string | null;
  status: string;
  received: string;
  txids: string[];
  late: boolean;
  review_reason: string | null;
  created_at: number;
  updated_at: number;
  expires_at: number;
  seen_at: number | null;
  paid_at: number | null;
  checked_at: number | null;
}

export interface Store {
  nextIndex(family: string, accountId: string): Promise<number>;
  insert(order: Order): Promise<void>;
  get(id: string): Promise<Order | null>;
  update(id: string, fields: Partial<Order>): Promise<void>;
  move(id: string, from: string[], to: string, fields?: Partial<Order>): Promise<Order | null>;
  due(lateSince?: number | null): Promise<Order[]>;
  openOrder(customerId: string): Promise<Order | null>;
  countSince(customerId: string, since: number): Promise<number>;
  find(statuses: string[] | null, network: string | null, limit: number): Promise<Order[]>;
}

export const COLUMNS = [
  "id", "customer_id", "ref", "usd", "coin", "network", "family", "account", "idx", "address", "memo",
  "reference", "amount", "units", "rate", "status", "received", "txids", "late", "review_reason",
  "created_at", "updated_at", "expires_at", "seen_at", "paid_at", "checked_at",
];
const INTS = new Set(["idx", "late", "created_at", "updated_at", "expires_at", "seen_at", "paid_at", "checked_at"]);
const clone = <T>(v: T): T => (v === null || v === undefined ? v : JSON.parse(JSON.stringify(v)));

export class MemoryStore implements Store {
  private orders = new Map<string, Order>();
  private counters = new Map<string, number>();

  async nextIndex(family: string, accountId: string) {
    const key = `${family}:${accountId}`;
    const next = (this.counters.get(key) ?? 0) + 1;
    this.counters.set(key, next);
    return next;
  }

  async insert(order: Order) {
    for (const field of ["memo", "reference"] as const) {
      if (order[field] && [...this.orders.values()].some((o) => o.network === order.network && o[field] === order[field])) throw new TagTaken(field);
    }
    this.orders.set(order.id, clone(order));
  }

  async get(id: string) {
    return clone(this.orders.get(id) ?? null);
  }

  async update(id: string, fields: Partial<Order>) {
    const order = this.orders.get(id);
    if (order) Object.assign(order, clone(fields));
  }

  async move(id: string, from: string[], to: string, fields: Partial<Order> = {}) {
    const order = this.orders.get(id);
    if (!order || !from.includes(order.status)) return null;
    Object.assign(order, clone(fields), { status: to });
    return clone(order);
  }

  async due(lateSince: number | null = null) {
    return [...this.orders.values()]
      .filter((o) => ACTIVE.includes(o.status) || (lateSince !== null && LAPSED.includes(o.status) && o.expires_at > lateSince))
      .map(clone);
  }

  async openOrder(customerId: string) {
    const found = [...this.orders.values()].filter((o) => o.customer_id === customerId && o.status === WAITING);
    found.sort((a, b) => b.created_at - a.created_at);
    return clone(found[0] ?? null);
  }

  async countSince(customerId: string, since: number) {
    return [...this.orders.values()].filter((o) => o.customer_id === customerId && o.created_at > since).length;
  }

  async find(statuses: string[] | null, network: string | null, limit: number) {
    return [...this.orders.values()]
      .filter((o) => (!statuses || statuses.includes(o.status)) && (!network || o.network === network))
      .sort((a, b) => b.updated_at - a.updated_at)
      .slice(0, limit)
      .map(clone);
  }
}

export interface SqlDriver {
  dialect: "sqlite" | "postgres" | "mysql";
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; changes: number }>;
  nextIndex?(key: string, table: string): Promise<number>;
}

export class SqlStore implements Store {
  private ready: Promise<void> | null = null;
  readonly orders: string;
  readonly counters: string;

  constructor(private driver: SqlDriver, prefix = "walletgate_") {
    this.orders = `${prefix}orders`;
    this.counters = `${prefix}counters`;
  }

  private q(sql: string, params: unknown[] = []) {
    return this.driver.query(sql, params);
  }

  private async setup() {
    const d = this.driver.dialect;
    const text = d === "mysql" ? "VARCHAR(191)" : "TEXT";
    const big = d === "sqlite" ? "INTEGER" : "BIGINT";
    const cols = COLUMNS.map((col) => {
      if (col === "id") return `id ${d === "mysql" ? "VARCHAR(32)" : "TEXT"} PRIMARY KEY`;
      if (INTS.has(col)) return `${col} ${big}`;
      if (["txids", "review_reason", "ref"].includes(col)) return `${col} TEXT`;
      return `${col} ${text}`;
    });
    await this.q(`CREATE TABLE IF NOT EXISTS ${this.orders} (${cols.join(", ")})`);
    await this.q(`CREATE TABLE IF NOT EXISTS ${this.counters} (id ${d === "mysql" ? "VARCHAR(191)" : "TEXT"} PRIMARY KEY, next ${big} NOT NULL)`);
    const indexes: [string, string][] = [["status", "status"], ["customer", "customer_id, created_at"], ["memo", "network, memo"], ["reference", "network, reference"]];
    for (const [name, on] of indexes) {
      const unique = name === "memo" || name === "reference" ? "UNIQUE " : "";
      const index = `${this.orders}_${name}`;
      if (d === "mysql") {
        const { rows } = await this.q(
          "SELECT COUNT(*) AS n FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?",
          [this.orders, index],
        );
        if (!Number(rows[0].n)) await this.q(`CREATE ${unique}INDEX ${index} ON ${this.orders} (${on})`);
      } else {
        await this.q(`CREATE ${unique}INDEX IF NOT EXISTS ${index} ON ${this.orders} (${on})`);
      }
    }
  }

  private init() {
    if (!this.ready) this.ready = this.setup().catch((e) => {
      this.ready = null;
      throw e;
    });
    return this.ready;
  }

  private row(r: any): Order | null {
    if (!r) return null;
    const o: any = {};
    for (const col of COLUMNS) o[col] = r[col] ?? null;
    for (const col of INTS) if (o[col] !== null) o[col] = Number(o[col]);
    o.txids = JSON.parse(o.txids || "[]");
    o.late = !!o.late;
    o.index = o.idx;
    delete o.idx;
    return o as Order;
  }

  private cols(fields: Partial<Order>): [string[], unknown[]] {
    const names: string[] = [];
    const values: unknown[] = [];
    for (const [key, value] of Object.entries(fields)) {
      const col = key === "index" ? "idx" : key;
      if (!COLUMNS.includes(col)) throw new Error(`unknown order field ${key}`);
      names.push(col);
      values.push(col === "txids" ? JSON.stringify(value ?? []) : col === "late" ? (value ? 1 : 0) : value ?? null);
    }
    return [names, values];
  }

  async nextIndex(family: string, accountId: string) {
    await this.init();
    const key = `${family}:${accountId}`;
    if (this.driver.nextIndex) return this.driver.nextIndex(key, this.counters);
    if (this.driver.dialect === "postgres") {
      const { rows } = await this.q(
        `INSERT INTO ${this.counters} (id, next) VALUES (?, 1) ON CONFLICT (id) DO UPDATE SET next = ${this.counters}.next + 1 RETURNING next`,
        [key],
      );
      return Number(rows[0].next);
    }
    throw new Error("this SQL driver needs a nextIndex implementation");
  }

  async insert(order: Order) {
    await this.init();
    const [names, values] = this.cols(order);
    try {
      await this.q(`INSERT INTO ${this.orders} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`, values);
    } catch (e) {
      const message = String((e as Error).message).toLowerCase();
      if (message.includes("unique") || message.includes("duplicate")) throw new TagTaken(message);
      throw e;
    }
  }

  async get(id: string) {
    await this.init();
    const { rows } = await this.q(`SELECT ${COLUMNS.join(", ")} FROM ${this.orders} WHERE id = ?`, [String(id)]);
    return this.row(rows[0]);
  }

  async update(id: string, fields: Partial<Order>) {
    await this.init();
    const [names, values] = this.cols(fields);
    if (names.length) await this.q(`UPDATE ${this.orders} SET ${names.map((n) => `${n} = ?`).join(", ")} WHERE id = ?`, [...values, id]);
  }

  async move(id: string, from: string[], to: string, fields: Partial<Order> = {}) {
    await this.init();
    const [names, values] = this.cols({ ...fields, status: to });
    const { changes } = await this.q(
      `UPDATE ${this.orders} SET ${names.map((n) => `${n} = ?`).join(", ")} WHERE id = ? AND status IN (${from.map(() => "?").join(", ")})`,
      [...values, id, ...from],
    );
    return changes === 1 ? this.get(id) : null;
  }

  private async select(where: string, params: unknown[], tail = "") {
    await this.init();
    const { rows } = await this.q(`SELECT ${COLUMNS.join(", ")} FROM ${this.orders} WHERE ${where} ${tail}`, params);
    return rows.map((r) => this.row(r)!);
  }

  due(lateSince: number | null = null) {
    let where = `status IN (${ACTIVE.map(() => "?").join(", ")})`;
    const params: unknown[] = [...ACTIVE];
    if (lateSince !== null) {
      where = `(${where}) OR (status IN (${LAPSED.map(() => "?").join(", ")}) AND expires_at > ?)`;
      params.push(...LAPSED, lateSince);
    }
    return this.select(where, params);
  }

  async openOrder(customerId: string) {
    const found = await this.select("customer_id = ? AND status = ?", [customerId, WAITING], "ORDER BY created_at DESC LIMIT 1");
    return found[0] ?? null;
  }

  async countSince(customerId: string, since: number) {
    await this.init();
    const { rows } = await this.q(`SELECT COUNT(*) AS n FROM ${this.orders} WHERE customer_id = ? AND created_at > ?`, [customerId, since]);
    return Number(rows[0].n);
  }

  find(statuses: string[] | null, network: string | null, limit: number) {
    const where = ["1 = 1"];
    const params: unknown[] = [];
    if (statuses) {
      where.push(`status IN (${statuses.map(() => "?").join(", ")})`);
      params.push(...statuses);
    }
    if (network) {
      where.push("network = ?");
      params.push(network);
    }
    return this.select(where.join(" AND "), params, `ORDER BY updated_at DESC LIMIT ${Math.max(1, Math.floor(limit))}`);
  }
}

function loadSqlite(path: string): SqlDriver {
  let db: any;
  try {
    const { DatabaseSync } = require("node:sqlite");
    db = new DatabaseSync(path);
  } catch {
    try {
      const Better = require("better-sqlite3");
      db = new Better(path);
    } catch {
      throw new Error("SQLite needs Node 22.13+ (built-in node:sqlite) or the better-sqlite3 package; or use memory:, postgresql://, mysql:// or mongodb://");
    }
  }
  db.exec("PRAGMA journal_mode=WAL");
  db.exec("PRAGMA busy_timeout=30000");
  const query = async (sql: string, params: unknown[] = []) => {
    const statement = db.prepare(sql);
    if (/^\s*(SELECT|INSERT .* RETURNING)/i.test(sql)) return { rows: statement.all(...params), changes: 0 };
    const result = statement.run(...params);
    return { rows: [], changes: Number(result.changes) };
  };
  return {
    dialect: "sqlite",
    query,
    async nextIndex(key, table) {
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare(`INSERT OR IGNORE INTO ${table} (id, next) VALUES (?, 0)`).run(key);
        db.prepare(`UPDATE ${table} SET next = next + 1 WHERE id = ?`).run(key);
        const value = Number(db.prepare(`SELECT next FROM ${table} WHERE id = ?`).get(key).next);
        db.exec("COMMIT");
        return value;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

export function sqliteStore(path = "walletgate.db", prefix?: string): SqlStore {
  return new SqlStore(loadSqlite(path), prefix);
}

export function postgresStore(pool: any, prefix?: string): SqlStore {
  return new SqlStore({
    dialect: "postgres",
    async query(sql, params = []) {
      let i = 0;
      const result = await pool.query(sql.replace(/\?/g, () => `$${++i}`), params);
      return { rows: result.rows ?? [], changes: result.rowCount ?? 0 };
    },
  }, prefix);
}

export function mysqlStore(pool: any, prefix?: string): SqlStore {
  return new SqlStore({
    dialect: "mysql",
    async query(sql, params = []) {
      const [result] = await pool.query(sql, params);
      return Array.isArray(result) ? { rows: result, changes: 0 } : { rows: [], changes: result.affectedRows ?? 0 };
    },
    async nextIndex(key, table) {
      const conn = await pool.getConnection();
      try {
        await conn.query(`INSERT INTO ${table} (id, next) VALUES (?, LAST_INSERT_ID(1)) ON DUPLICATE KEY UPDATE next = LAST_INSERT_ID(next + 1)`, [key]);
        const [rows] = await conn.query("SELECT LAST_INSERT_ID() AS next");
        return Number(rows[0].next);
      } finally {
        conn.release();
      }
    },
  }, prefix);
}

export class MongoStore implements Store {
  private ready: Promise<void> | null = null;
  private orders: any;
  private counters: any;

  constructor(db: any, prefix = "walletgate_") {
    this.orders = db.collection(`${prefix}orders`);
    this.counters = db.collection(`${prefix}counters`);
  }

  private init() {
    if (!this.ready) {
      this.ready = (async () => {
        await this.orders.createIndex({ status: 1 });
        await this.orders.createIndex({ customer_id: 1, created_at: -1 });
        for (const field of ["memo", "reference"]) {
          await this.orders.createIndex({ network: 1, [field]: 1 }, { unique: true, partialFilterExpression: { [field]: { $type: "string" } } });
        }
      })();
    }
    return this.ready;
  }

  private doc(d: any): Order | null {
    if (!d) return null;
    const { _id, ...rest } = d;
    return { id: _id, ...rest } as Order;
  }

  async nextIndex(family: string, accountId: string) {
    await this.init();
    const result = await this.counters.findOneAndUpdate({ _id: `${family}:${accountId}` }, { $inc: { next: 1 } }, { upsert: true, returnDocument: "after" });
    return Number((result?.value ?? result).next);
  }

  async insert(order: Order) {
    await this.init();
    const { id, ...rest } = order;
    try {
      await this.orders.insertOne({ _id: id, ...rest });
    } catch (e: any) {
      if (e?.code === 11000) throw new TagTaken(String(e.message));
      throw e;
    }
  }

  async get(id: string) {
    await this.init();
    return this.doc(await this.orders.findOne({ _id: String(id) }));
  }

  async update(id: string, fields: Partial<Order>) {
    await this.init();
    if (Object.keys(fields).length) await this.orders.updateOne({ _id: id }, { $set: fields });
  }

  async move(id: string, from: string[], to: string, fields: Partial<Order> = {}) {
    await this.init();
    const result = await this.orders.findOneAndUpdate({ _id: id, status: { $in: from } }, { $set: { ...fields, status: to } }, { returnDocument: "after" });
    return this.doc(result && "value" in result && "ok" in result ? result.value : result);
  }

  async due(lateSince: number | null = null) {
    await this.init();
    let query: any = { status: { $in: ACTIVE } };
    if (lateSince !== null) query = { $or: [query, { status: { $in: LAPSED }, expires_at: { $gt: lateSince } }] };
    return (await this.orders.find(query).toArray()).map((d: any) => this.doc(d)!);
  }

  async openOrder(customerId: string) {
    await this.init();
    return this.doc(await this.orders.findOne({ customer_id: customerId, status: WAITING }, { sort: { created_at: -1 } }));
  }

  async countSince(customerId: string, since: number) {
    await this.init();
    return this.orders.countDocuments({ customer_id: customerId, created_at: { $gt: since } });
  }

  async find(statuses: string[] | null, network: string | null, limit: number) {
    await this.init();
    const query: any = {};
    if (statuses) query.status = { $in: statuses };
    if (network) query.network = network;
    return (await this.orders.find(query).sort({ updated_at: -1 }).limit(Math.floor(limit)).toArray()).map((d: any) => this.doc(d)!);
  }
}

export function openStore(url?: string | Store | null): Store {
  if (url && typeof url !== "string") return url;
  const text = (url || process.env.WALLETGATE_STORE || "sqlite:walletgate.db").trim();
  if (text === "memory" || text === "memory:") return new MemoryStore();
  if (text.startsWith("sqlite:")) {
    let path = text.slice("sqlite:".length);
    if (path.startsWith("///")) path = path.slice(3);
    else if (path.startsWith("//")) path = path.slice(2);
    return sqliteStore(decodeURIComponent(path) || "walletgate.db");
  }
  const scheme = text.split(":")[0];
  if (scheme === "mongodb" || scheme === "mongodb+srv") {
    const { MongoClient } = require("mongodb");
    const client = new MongoClient(text);
    const name = new URL(text).pathname.replace(/^\//, "") || "walletgate";
    return new MongoStore(client.db(name));
  }
  if (scheme === "postgres" || scheme === "postgresql") {
    const { Pool } = require("pg");
    return postgresStore(new Pool({ connectionString: text }));
  }
  if (scheme === "mysql" || scheme === "mariadb") {
    const mysql = require("mysql2/promise");
    return mysqlStore(mysql.createPool(text.replace(/^mariadb:/, "mysql:")));
  }
  throw new Error(`unknown store URL ${JSON.stringify(text)}: use sqlite:walletgate.db, memory:, mongodb://, postgresql:// or mysql://`);
}
