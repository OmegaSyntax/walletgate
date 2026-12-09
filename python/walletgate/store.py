import copy
import json
import os
import threading
from urllib.parse import unquote, urlparse

WAITING = "waiting"
CONFIRMING = "confirming"
PAID = "paid"
DONE = "done"
EXPIRED = "expired"
CANCELLED = "cancelled"
REVIEW = "review"
APPROVED = "approved"
REJECTED = "rejected"

ACTIVE = (WAITING, CONFIRMING)
LAPSED = (EXPIRED, CANCELLED)
FINISHED = (PAID, DONE, APPROVED, REVIEW, REJECTED)

COLUMNS = (
    "id", "customer_id", "ref", "usd", "coin", "network", "family", "account", "idx", "address", "memo",
    "reference", "amount", "units", "rate", "status", "received", "txids", "late", "review_reason",
    "created_at", "updated_at", "expires_at", "seen_at", "paid_at", "checked_at",
)
INTS = ("idx", "late", "created_at", "updated_at", "expires_at", "seen_at", "paid_at", "checked_at")


class TagTaken(Exception):
    pass


class MemoryStore:
    def __init__(self):
        self._orders = {}
        self._counters = {}
        self._lock = threading.Lock()

    def next_index(self, family, account_id):
        with self._lock:
            key = f"{family}:{account_id}"
            self._counters[key] = self._counters.get(key, 0) + 1
            return self._counters[key]

    def insert(self, order):
        with self._lock:
            for field in ("memo", "reference"):
                if order.get(field) and any(
                    o["network"] == order["network"] and o.get(field) == order[field] for o in self._orders.values()
                ):
                    raise TagTaken(field)
            self._orders[order["id"]] = copy.deepcopy(order)

    def get(self, order_id):
        with self._lock:
            order = self._orders.get(order_id)
            return copy.deepcopy(order) if order else None

    def update(self, order_id, fields):
        with self._lock:
            if order_id in self._orders:
                self._orders[order_id].update(copy.deepcopy(fields))

    def move(self, order_id, from_statuses, status, fields=None):
        with self._lock:
            order = self._orders.get(order_id)
            if not order or order["status"] not in from_statuses:
                return None
            order.update(copy.deepcopy(fields or {}))
            order["status"] = status
            return copy.deepcopy(order)

    def due(self, late_since=None):
        with self._lock:
            return [
                copy.deepcopy(o) for o in self._orders.values()
                if o["status"] in ACTIVE or (late_since is not None and o["status"] in LAPSED and o["expires_at"] > late_since)
            ]

    def open_order(self, customer_id):
        with self._lock:
            found = [o for o in self._orders.values() if o["customer_id"] == customer_id and o["status"] == WAITING]
            return copy.deepcopy(max(found, key=lambda o: o["created_at"])) if found else None

    def count_since(self, customer_id, since):
        with self._lock:
            return sum(1 for o in self._orders.values() if o["customer_id"] == customer_id and o["created_at"] > since)

    def find(self, statuses=None, network=None, limit=100):
        with self._lock:
            found = [
                o for o in self._orders.values()
                if (statuses is None or o["status"] in statuses) and (network is None or o["network"] == network)
            ]
            found.sort(key=lambda o: o["updated_at"], reverse=True)
            return [copy.deepcopy(o) for o in found[:limit]]


class SQLStore:
    def __init__(self, connect, dialect, prefix="walletgate_"):
        self._connect = connect
        self._dialect = dialect
        self._conn = None
        self._lock = threading.RLock()
        self.orders = f"{prefix}orders"
        self.counters = f"{prefix}counters"
        self._ph = "?" if dialect == "sqlite" else "%s"
        self._setup()

    def _db(self):
        if self._conn is None:
            self._conn = self._connect()
        elif self._dialect == "mysql":
            self._conn.ping(reconnect=True)
        elif self._dialect == "postgres" and self._conn.closed:
            self._conn = self._connect()
        return self._conn

    def _run(self, sql, params=(), fetch=None):
        with self._lock:
            cur = self._db().cursor()
            try:
                cur.execute(sql.replace("?", self._ph), params)
                if fetch == "one":
                    return cur.fetchone()
                if fetch == "all":
                    return cur.fetchall()
                return cur.rowcount
            finally:
                cur.close()

    def _setup(self):
        text = "TEXT" if self._dialect != "mysql" else "VARCHAR(191)"
        big = "BIGINT" if self._dialect != "sqlite" else "INTEGER"
        cols = []
        for col in COLUMNS:
            if col == "id":
                cols.append(f"id {'VARCHAR(32)' if self._dialect == 'mysql' else 'TEXT'} PRIMARY KEY")
            elif col in INTS:
                cols.append(f"{col} {big}")
            elif col in ("txids", "review_reason", "ref"):
                cols.append(f"{col} TEXT")
            else:
                cols.append(f"{col} {text}")
        self._run(f"CREATE TABLE IF NOT EXISTS {self.orders} ({', '.join(cols)})")
        key = "VARCHAR(191)" if self._dialect == "mysql" else "TEXT"
        self._run(f"CREATE TABLE IF NOT EXISTS {self.counters} (id {key} PRIMARY KEY, next {big} NOT NULL)")
        indexes = (
            ("status", "status"), ("customer", "customer_id, created_at"),
            ("memo", "network, memo"), ("reference", "network, reference"),
        )
        for name, cols_ in indexes:
            unique = "UNIQUE " if name in ("memo", "reference") else ""
            index = f"{self.orders}_{name}"
            if self._dialect == "mysql":
                exists = self._run(
                    "SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() "
                    "AND table_name = ? AND index_name = ?", (self.orders, index), fetch="one")[0]
                if not exists:
                    self._run(f"CREATE {unique}INDEX {index} ON {self.orders} ({cols_})")
            else:
                self._run(f"CREATE {unique}INDEX IF NOT EXISTS {index} ON {self.orders} ({cols_})")

    def _row(self, row):
        if row is None:
            return None
        order = dict(zip(COLUMNS, row))
        order["txids"] = json.loads(order["txids"] or "[]")
        order["late"] = bool(order["late"])
        order["index"] = order.pop("idx")
        return order

    def _cols(self, fields):
        out = {}
        for key, value in fields.items():
            if key == "index":
                key = "idx"
            if key not in COLUMNS:
                raise ValueError(f"unknown order field {key!r}")
            if key == "txids":
                value = json.dumps(list(value or []))
            elif key == "late":
                value = int(bool(value))
            out[key] = value
        return out

    def next_index(self, family, account_id):
        key = f"{family}:{account_id}"
        with self._lock:
            if self._dialect == "postgres":
                return self._run(
                    f"INSERT INTO {self.counters} (id, next) VALUES (?, 1) ON CONFLICT (id) "
                    f"DO UPDATE SET next = {self.counters}.next + 1 RETURNING next", (key,), fetch="one")[0]
            if self._dialect == "mysql":
                self._run(
                    f"INSERT INTO {self.counters} (id, next) VALUES (?, LAST_INSERT_ID(1)) "
                    "ON DUPLICATE KEY UPDATE next = LAST_INSERT_ID(next + 1)", (key,))
                return int(self._run("SELECT LAST_INSERT_ID()", fetch="one")[0])
            self._run("BEGIN IMMEDIATE")
            try:
                self._run(f"INSERT OR IGNORE INTO {self.counters} (id, next) VALUES (?, 0)", (key,))
                self._run(f"UPDATE {self.counters} SET next = next + 1 WHERE id = ?", (key,))
                value = self._run(f"SELECT next FROM {self.counters} WHERE id = ?", (key,), fetch="one")[0]
                self._run("COMMIT")
                return value
            except BaseException:
                self._run("ROLLBACK")
                raise

    def insert(self, order):
        cols = self._cols(order)
        try:
            self._run(
                f"INSERT INTO {self.orders} ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})",
                tuple(cols.values()))
        except Exception as e:
            if "unique" in str(e).lower() or "duplicate" in str(e).lower():
                raise TagTaken(str(e)) from None
            raise

    def get(self, order_id):
        return self._row(self._run(
            f"SELECT {', '.join(COLUMNS)} FROM {self.orders} WHERE id = ?", (str(order_id),), fetch="one"))

    def update(self, order_id, fields):
        cols = self._cols(fields)
        if cols:
            self._run(
                f"UPDATE {self.orders} SET {', '.join(f'{k} = ?' for k in cols)} WHERE id = ?",
                (*cols.values(), order_id))

    def move(self, order_id, from_statuses, status, fields=None):
        cols = self._cols({**(fields or {}), "status": status})
        with self._lock:
            changed = self._run(
                f"UPDATE {self.orders} SET {', '.join(f'{k} = ?' for k in cols)} "
                f"WHERE id = ? AND status IN ({', '.join('?' * len(from_statuses))})",
                (*cols.values(), order_id, *from_statuses))
            return self.get(order_id) if changed == 1 else None

    def _select(self, where, params, tail=""):
        rows = self._run(f"SELECT {', '.join(COLUMNS)} FROM {self.orders} WHERE {where} {tail}", params, fetch="all")
        return [self._row(r) for r in rows]

    def due(self, late_since=None):
        where = f"status IN ({', '.join('?' * len(ACTIVE))})"
        params = list(ACTIVE)
        if late_since is not None:
            where = f"({where}) OR (status IN ({', '.join('?' * len(LAPSED))}) AND expires_at > ?)"
            params += [*LAPSED, late_since]
        return self._select(where, tuple(params))

    def open_order(self, customer_id):
        found = self._select("customer_id = ? AND status = ?", (customer_id, WAITING), "ORDER BY created_at DESC LIMIT 1")
        return found[0] if found else None

    def count_since(self, customer_id, since):
        return self._run(
            f"SELECT COUNT(*) FROM {self.orders} WHERE customer_id = ? AND created_at > ?",
            (customer_id, since), fetch="one")[0]

    def find(self, statuses=None, network=None, limit=100):
        where, params = ["1 = 1"], []
        if statuses is not None:
            where.append(f"status IN ({', '.join('?' * len(statuses))})")
            params += list(statuses)
        if network is not None:
            where.append("network = ?")
            params.append(network)
        return self._select(" AND ".join(where), tuple(params), f"ORDER BY updated_at DESC LIMIT {int(limit)}")


class MongoStore:
    def __init__(self, database, prefix="walletgate_"):
        from pymongo import ASCENDING, DESCENDING

        self._orders = database[f"{prefix}orders"]
        self._counters = database[f"{prefix}counters"]
        self._orders.create_index("status")
        self._orders.create_index([("customer_id", ASCENDING), ("created_at", DESCENDING)])
        for field in ("memo", "reference"):
            self._orders.create_index(
                [("network", ASCENDING), (field, ASCENDING)], unique=True,
                partialFilterExpression={field: {"$type": "string"}})

    @staticmethod
    def _doc(doc):
        if doc is None:
            return None
        doc = dict(doc)
        doc["id"] = doc.pop("_id")
        return doc

    def next_index(self, family, account_id):
        from pymongo import ReturnDocument

        doc = self._counters.find_one_and_update(
            {"_id": f"{family}:{account_id}"}, {"$inc": {"next": 1}}, upsert=True, return_document=ReturnDocument.AFTER)
        return doc["next"]

    def insert(self, order):
        from pymongo.errors import DuplicateKeyError

        doc = dict(order)
        doc["_id"] = doc.pop("id")
        try:
            self._orders.insert_one(doc)
        except DuplicateKeyError as e:
            raise TagTaken(str(e)) from None

    def get(self, order_id):
        return self._doc(self._orders.find_one({"_id": str(order_id)}))

    def update(self, order_id, fields):
        if fields:
            self._orders.update_one({"_id": order_id}, {"$set": dict(fields)})

    def move(self, order_id, from_statuses, status, fields=None):
        from pymongo import ReturnDocument

        return self._doc(self._orders.find_one_and_update(
            {"_id": order_id, "status": {"$in": list(from_statuses)}},
            {"$set": {**(fields or {}), "status": status}}, return_document=ReturnDocument.AFTER))

    def due(self, late_since=None):
        query = {"status": {"$in": list(ACTIVE)}}
        if late_since is not None:
            query = {"$or": [query, {"status": {"$in": list(LAPSED)}, "expires_at": {"$gt": late_since}}]}
        return [self._doc(d) for d in self._orders.find(query)]

    def open_order(self, customer_id):
        return self._doc(self._orders.find_one({"customer_id": customer_id, "status": WAITING}, sort=[("created_at", -1)]))

    def count_since(self, customer_id, since):
        return self._orders.count_documents({"customer_id": customer_id, "created_at": {"$gt": since}})

    def find(self, statuses=None, network=None, limit=100):
        query = {}
        if statuses is not None:
            query["status"] = {"$in": list(statuses)}
        if network is not None:
            query["network"] = network
        return [self._doc(d) for d in self._orders.find(query).sort("updated_at", -1).limit(int(limit))]


def sqlite_store(path="walletgate.db"):
    import sqlite3

    def connect():
        conn = sqlite3.connect(path, timeout=30, isolation_level=None, check_same_thread=False)
        conn.execute("PRAGMA journal_mode=WAL")
        return conn

    return SQLStore(connect, "sqlite")


def open_store(url=None):
    if url is None or isinstance(url, str) and not url.strip():
        url = os.environ.get("WALLETGATE_STORE") or "sqlite:///walletgate.db"
    if not isinstance(url, str):
        return url
    url = url.strip()
    if url in ("memory", "memory:"):
        return MemoryStore()
    if url.startswith("sqlite:"):
        path = url[len("sqlite:"):]
        if path.startswith("///"):
            path = path[3:]
        elif path.startswith("//"):
            path = path[2:]
        return sqlite_store(unquote(path) or "walletgate.db")
    if url.startswith(("mongodb://", "mongodb+srv://")):
        from pymongo import MongoClient

        client = MongoClient(url)
        name = urlparse(url).path.lstrip("/").split("?")[0] or "walletgate"
        return MongoStore(client[name])
    parts = urlparse(url)
    if parts.scheme in ("postgres", "postgresql"):
        try:
            import psycopg

            return SQLStore(lambda: psycopg.connect(url, autocommit=True), "postgres")
        except ImportError:
            import psycopg2

            def connect():
                conn = psycopg2.connect(url)
                conn.autocommit = True
                return conn

            return SQLStore(connect, "postgres")
    if parts.scheme in ("mysql", "mariadb"):
        import pymysql

        def connect():
            return pymysql.connect(
                host=parts.hostname or "localhost", port=parts.port or 3306, user=unquote(parts.username or ""),
                password=unquote(parts.password or ""), database=parts.path.lstrip("/"), autocommit=True, charset="utf8mb4")

        return SQLStore(connect, "mysql")
    raise ValueError(f"unknown store URL {url!r}: use sqlite:///file.db, memory:, mongodb://, postgresql:// or mysql://")
