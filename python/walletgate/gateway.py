import asyncio
import dataclasses
import inspect
import logging
import os
import re
import secrets
import threading
import time
import urllib.parse

from . import _crypto as c
from . import amounts
from .chains import CHAINS, COINS, DEFAULT_ORDER, FAMILIES
from .errors import ChainError, ConfigError, LimitError, OrderError, PriceError, WalletgateError
from .keys import AccountKey, SolanaAddress, TonAddress, ensure_selftest
from .rates import Rates
from .readers import Readers
from .store import (ACTIVE, APPROVED, CANCELLED, CONFIRMING, DONE, EXPIRED, LAPSED, PAID, REJECTED, REVIEW, WAITING,
                    TagTaken, open_store)

log = logging.getLogger("walletgate")

CHECK_EVERY = 30
LATE_EVERY = 10
LATE_WINDOW = 3 * 86400
CONFIRM_TIMEOUT = 2 * 86400
MAX_ORDERS_PER_DAY = 10
MANUAL_CHECK_GAP = 10
SCAN_LIMIT = 100
REUSE_MIN_LEFT = 600
EVENTS = ("detected", "partial", "paid", "expired", "review")
ORDER_ID = re.compile(r"^[0-9a-f]{24}$")


def _split(value):
    if value is None:
        return None
    if isinstance(value, str):
        return value.replace(",", " ").split()
    return [str(v) for v in value]


class Gateway:
    def __init__(self, keys=None, addresses=None, store=None, endpoints=None, api_keys=None, confirmations=None,
                 order_minutes=120, tolerance_percent="1", chains=None, coins=None, on_detected=None,
                 on_partial=None, on_paid=None, on_expired=None, on_review=None, readers=None, rates=None,
                 clock=None):
        try:
            ensure_selftest()
        except Exception as e:
            raise ConfigError(f"address self-test failed, refusing to run: {e}") from e
        errors = []
        self.clock = clock or (lambda: int(time.time()))
        self.accounts = {}
        for family, text in (keys or {}).items():
            if not text:
                continue
            if family not in FAMILIES:
                errors.append(f"keys: unknown family {family!r}, use some of: {', '.join(f for f in FAMILIES if FAMILIES[f]['model'] == 'A')}")
            elif FAMILIES[family]["model"] != "A":
                errors.append(f"keys: {family} takes an address, put it in addresses")
            else:
                try:
                    self.accounts[family] = AccountKey(text, family)
                except ValueError as e:
                    errors.append(f"{FAMILIES[family]['env']}: {e}")
        for family, text in (addresses or {}).items():
            if not text:
                continue
            if family not in FAMILIES or FAMILIES[family]["model"] != "B":
                errors.append(f"addresses: unknown tag chain {family!r}")
                continue
            try:
                self.accounts[family] = {"ton": TonAddress, "solana": SolanaAddress}[FAMILIES[family]["kind"]](text)
            except ValueError as e:
                errors.append(f"{FAMILIES[family]['env']}: {e}")

        self.api_keys = {k: v for k, v in (api_keys or {}).items() if v}
        endpoints = {k: _split(v) for k, v in (endpoints or {}).items() if v}
        confirmations = dict(confirmations or {})
        self.all_chains = {}
        for chain in CHAINS.values():
            changes = {}
            if chain.id in endpoints:
                changes["endpoints"] = tuple(endpoints[chain.id])
            elif chain.keyed_endpoint and self.api_keys.get(chain.api_key):
                changes["endpoints"] = (chain.keyed_endpoint,) + tuple(e for e in chain.endpoints if e != chain.keyed_endpoint)
            if chain.id in confirmations:
                try:
                    changes["confirmations"] = max(0, int(confirmations[chain.id]))
                except (TypeError, ValueError):
                    errors.append(f"confirmations for {chain.id} must be a whole number")
            self.all_chains[chain.id] = dataclasses.replace(chain, **changes)
        for name in list(endpoints) + list(confirmations):
            if name not in CHAINS:
                errors.append(f"unknown chain {name!r} in endpoints/confirmations")

        order = _split(chains) or list(DEFAULT_ORDER)
        for chain_id in order:
            if chain_id not in CHAINS:
                errors.append(f"chains: unknown chain {chain_id!r}, use some of: {' '.join(DEFAULT_ORDER)}")
        wanted = _split(coins)
        for coin_id in wanted or []:
            if coin_id not in COINS:
                errors.append(f"coins: unknown coin {coin_id!r}, use some of: {' '.join(COINS)}")
        try:
            self.order_minutes = int(order_minutes)
            if not 5 <= self.order_minutes <= 10080:
                raise ValueError
        except (TypeError, ValueError):
            errors.append("order_minutes must be a whole number from 5 to 10080")
        try:
            self.tolerance_bp = amounts.tolerance_bp(tolerance_percent)
        except ValueError:
            errors.append("tolerance_percent must be a number such as 1 or 0.5")
        if errors:
            raise ConfigError("walletgate setup problem:\n" + "\n".join(f"- {e}" for e in errors))

        self.chains = {
            cid: self.all_chains[cid] for cid in dict.fromkeys(order)
            if cid in CHAINS and CHAINS[cid].family in self.accounts
        }
        self.coins = {
            coin.id: coin for cid in self.chains for coin in COINS.values()
            if coin.chain == cid and (wanted is None or coin.id in wanted)
        }
        self.chains = {cid: c for cid, c in self.chains.items() if any(x.chain == cid for x in self.coins.values())}
        self.store = open_store(store)
        self.readers = readers or Readers(self.api_keys, clock=self.clock)
        self.rates = rates or Rates(clock=self.clock)
        self._handlers = {event: [] for event in EVENTS}
        for event, handler in (("detected", on_detected), ("partial", on_partial), ("paid", on_paid),
                               ("expired", on_expired), ("review", on_review)):
            if handler:
                self._handlers[event].append(handler)
        self._lock = threading.RLock()
        self._loop = None
        self._thread = None
        self._stop = threading.Event()

    @classmethod
    def from_env(cls, environ=None, **overrides):
        env = os.environ if environ is None else environ
        config = {
            "keys": {f: env.get(s["env"]) for f, s in FAMILIES.items() if s["model"] == "A" and env.get(s["env"])},
            "addresses": {f: env.get(s["env"]) for f, s in FAMILIES.items() if s["model"] == "B" and env.get(s["env"])},
            "endpoints": {c: env[f"WALLETGATE_{c.upper()}_API"] for c in CHAINS if env.get(f"WALLETGATE_{c.upper()}_API")},
            "confirmations": {c: env[f"WALLETGATE_{c.upper()}_CONFIRMATIONS"] for c in CHAINS if env.get(f"WALLETGATE_{c.upper()}_CONFIRMATIONS")},
            "api_keys": {"trongrid": env.get("WALLETGATE_TRONGRID_API_KEY"), "toncenter": env.get("WALLETGATE_TONCENTER_API_KEY")},
            "chains": env.get("WALLETGATE_CHAINS") or None,
            "coins": env.get("WALLETGATE_COINS") or None,
            "order_minutes": env.get("WALLETGATE_ORDER_MINUTES") or 120,
            "tolerance_percent": env.get("WALLETGATE_TOLERANCE_PERCENT") or "1",
            "store": env.get("WALLETGATE_STORE") or None,
        }
        config.update(overrides)
        return cls(**config)

    def on(self, event, handler):
        if event not in EVENTS:
            raise ValueError(f"unknown event {event!r}, use one of: {', '.join(EVENTS)}")
        self._handlers[event].append(handler)
        return handler

    def on_detected(self, handler):
        return self.on("detected", handler)

    def on_partial(self, handler):
        return self.on("partial", handler)

    def on_paid(self, handler):
        return self.on("paid", handler)

    def on_expired(self, handler):
        return self.on("expired", handler)

    def on_review(self, handler):
        return self.on("review", handler)

    @property
    def enabled(self):
        return bool(self.coins)

    def list_chains(self):
        return [
            {
                "chain": chain.id, "name": chain.name, "short": chain.short, "model": chain.model,
                "memo_kind": chain.memo_kind, "eta": chain.eta,
                "coins": [{"id": c.id, "symbol": c.symbol, "name": c.name or c.symbol, "stable": c.stable}
                          for c in self.coins.values() if c.chain == chain.id],
            }
            for chain in self.chains.values()
        ]

    def create_order(self, usd, coin, ref="", customer_id=None):
        coin_obj = self.coins.get(str(coin))
        if coin_obj is None:
            raise OrderError(f"coin {str(coin)[:40]!r} is not offered")
        try:
            usd_text = amounts.normalize(str(usd))
            value, scale = amounts.parse(usd_text)
        except ValueError:
            raise OrderError("usd must be a positive number") from None
        if value <= 0 or value > 1_000_000 * 10 ** scale:
            raise OrderError("usd must be more than 0 and at most 1000000")
        ref = "" if ref is None else str(ref)
        if len(ref) > 256:
            raise OrderError("ref is longer than 256 characters")
        if customer_id is not None:
            customer_id = str(customer_id)
            if len(customer_id) > 128:
                raise OrderError("customer_id is longer than 128 characters")
        now = self.clock()

        if customer_id is not None:
            current = self.store.open_order(customer_id)
            if current and not int(current.get("received") or 0):
                if (current["coin"] == coin_obj.id and current["ref"] == ref and current["usd"] == usd_text
                        and current["expires_at"] > now + REUSE_MIN_LEFT):
                    return self._view(current)
                self.store.move(current["id"], [WAITING], CANCELLED, {"updated_at": now})
            if self.store.count_since(customer_id, now - 86400) >= MAX_ORDERS_PER_DAY:
                raise LimitError("too many orders today for this customer")

        chain = self.all_chains[coin_obj.chain]
        rate = None
        if not coin_obj.stable:
            try:
                rate = self.rates.usd(coin_obj)
            except Exception as e:
                raise PriceError(f"couldn't get the {coin_obj.symbol} price right now, try again in a minute") from e
        amount, units = amounts.order_amount(usd_text, rate, coin_obj.places, coin_obj.decimals)
        account = self.accounts[chain.family]
        if chain.model == "A":
            index, address = self._fresh_address(chain, coin_obj, account)
        else:
            index, address = 0, account.address()

        order = {
            "id": None, "customer_id": customer_id, "ref": ref, "usd": usd_text, "coin": coin_obj.id,
            "network": chain.id, "family": chain.family, "account": account.id, "index": index, "address": address,
            "memo": None, "reference": None, "amount": amount, "units": units, "rate": rate, "status": WAITING,
            "received": "0", "txids": [], "late": False, "review_reason": None, "created_at": now, "updated_at": now,
            "expires_at": now + self.order_minutes * 60, "seen_at": None, "paid_at": None, "checked_at": None,
        }
        for _ in range(20):
            order["id"] = secrets.token_hex(12)
            if chain.model == "B":
                order["memo"] = str(10_000_000 + secrets.randbelow(90_000_000))
            if chain.family == "solana":
                order["reference"] = c.b58encode(secrets.token_bytes(32))
            try:
                self.store.insert(order)
                return self._view(order)
            except TagTaken:
                continue
        raise WalletgateError("couldn't pick a unique order tag, try again")

    def _fresh_address(self, chain, coin, account):
        for _ in range(SCAN_LIMIT):
            index = self.store.next_index(chain.family, account.id)
            try:
                candidate = account.address(index)
            except ValueError:
                continue
            try:
                used = self.readers.read(chain, coin, candidate).total > 0
            except Exception as e:
                raise ChainError(f"can't check {chain.name} right now, so no address was handed out: {e}") from e
            if not used:
                return index, candidate
            log.info("walletgate: %s address #%s already received money, skipping it", chain.id, index)
        raise ChainError(f"no unused {chain.name} address found in {SCAN_LIMIT} tries")

    def get_order(self, order_id):
        order = self._load(order_id)
        return self._view(order) if order else None

    def _load(self, order_id):
        if not isinstance(order_id, str) or not ORDER_ID.match(order_id):
            return None
        return self.store.get(order_id)

    def check_order(self, order_id, force=False):
        order = self._load(order_id)
        if not order:
            return None
        error = None
        if order["status"] in ACTIVE:
            now = self.clock()
            if force or now - (order.get("checked_at") or 0) >= MANUAL_CHECK_GAP:
                self.store.update(order["id"], {"checked_at": now})
                try:
                    self._process(order["id"])
                except Exception as e:
                    log.warning("walletgate: checking order %s failed: %r", order["id"], e)
                    error = str(e)
                order = self.store.get(order["id"])
        view = self._view(order)
        if error:
            view["check_error"] = error
        return view

    def cancel_order(self, order_id, customer_id=None):
        order = self._load(order_id)
        if not order or (customer_id is not None and order["customer_id"] != str(customer_id)):
            return False
        if int(order.get("received") or 0):
            return False
        return self.store.move(order["id"], [WAITING], CANCELLED, {"updated_at": self.clock()}) is not None

    def check_due(self):
        passes = self.store.next_index("watch", "passes")
        late_since = self.clock() - LATE_WINDOW if passes % LATE_EVERY == 1 else None
        checked = 0
        for order in self.store.due(late_since):
            try:
                self._process(order["id"])
                checked += 1
            except Exception as e:
                log.warning("walletgate: checking order %s failed, will retry: %r", order["id"], e)
        return checked

    def approve(self, order_id):
        order = self._load(order_id)
        if not order:
            return None
        now = self.clock()
        order = self.store.move(order["id"], [REVIEW], APPROVED, {"updated_at": now})
        if not order:
            return None
        try:
            self._emit("paid", order, strict=True)
        except Exception as e:
            self.store.update(order["id"], {"review_reason": f"approved, but the on_paid handler failed: {e}"})
            raise
        return self._view(order)

    def reject(self, order_id):
        order = self._load(order_id)
        if not order:
            return None
        order = self.store.move(order["id"], [REVIEW], REJECTED, {"updated_at": self.clock()})
        return self._view(order) if order else None

    def self_check(self):
        out = []
        for family, account in self.accounts.items():
            out.append({
                "family": family, "label": account.label, "index": 0, "address": account.address(0),
                "chains": [c.id for c in CHAINS.values() if c.family == family],
            })
        return out

    def export_paid(self, chain):
        rows = self.store.find(None, network=str(chain), limit=1_000_000)
        return [
            {"order_id": o["id"], "index": o["index"], "address": o["address"], "coin": o["coin"],
             "status": o["status"], "received": o["received"], "account": o["account"]}
            for o in rows if o["status"] not in ACTIVE and int(o.get("received") or 0) > 0
            and FAMILIES[o["family"]]["model"] == "A"
        ]

    def find_orders(self, statuses=None, chain=None, limit=50):
        return [self._view(o) for o in self.store.find(statuses, network=chain, limit=limit)]

    def reviews(self, limit=50):
        return self.find_orders([REVIEW], limit=limit)

    def _process(self, order_id):
        with self._lock:
            order = self.store.get(order_id)
            if not order or order["status"] not in ACTIVE + LAPSED:
                return
            now = self.clock()
            if order["status"] in LAPSED and order["expires_at"] <= now - LATE_WINDOW:
                return
            coin = COINS[order["coin"]]
            chain = self.all_chains[coin.chain]
            extra = {"reference": order["reference"]} if order.get("reference") else {}
            seen = self.readers.read(chain, coin, order["address"], order.get("memo"), order["created_at"], **extra)
            self._apply(order, coin, seen, now)

    def _apply(self, order, coin, seen, now):
        status = order["status"]
        enough = amounts.enough(order["units"], self.tolerance_bp)
        before = int(order.get("received") or 0)

        if seen.total != before:
            fields = {"received": str(seen.total), "txids": list(seen.txids), "updated_at": now}
            if seen.total and not order.get("seen_at"):
                fields["seen_at"] = now
            self.store.update(order["id"], fields)
            order.update(fields)

        if status in LAPSED:
            if not seen.total:
                return
            if seen.total < enough:
                return self._to_review(order, "paid after the order had expired, and less than the price", now)
            if not coin.stable:
                return self._to_review(order, f"paid after the order had expired, the {coin.symbol} rate may have changed", now)
            moved = self.store.move(order["id"], [status], CONFIRMING, {"late": True, "updated_at": now})
            if not moved:
                return
            order, status = moved, CONFIRMING
            if seen.confirmed < enough:
                self._emit("detected", order)

        if seen.confirmed >= enough:
            return self._complete(order, now)

        if seen.total >= enough and status == WAITING:
            moved = self.store.move(order["id"], [WAITING], CONFIRMING, {"updated_at": now})
            if moved:
                self._emit("detected", moved)
            return

        if status == CONFIRMING:
            if now - (order.get("seen_at") or now) > CONFIRM_TIMEOUT:
                self._to_review(order, "the payment was seen but did not confirm within 2 days", now)
            return

        if now < order["expires_at"]:
            if seen.total != before and seen.total:
                self._emit("partial", order)
            return
        if seen.total:
            got = amounts.display(seen.total, coin.decimals)
            self._to_review(order, f"paid {got} of {order['amount']} {coin.symbol} before the order expired", now)
        else:
            moved = self.store.move(order["id"], [WAITING], EXPIRED, {"updated_at": now})
            if moved:
                self._emit("expired", moved)

    def _complete(self, order, now):
        order = self.store.move(order["id"], ACTIVE, PAID, {"paid_at": now, "updated_at": now})
        if not order:
            return
        try:
            self._emit("paid", order, strict=True)
        except Exception as e:
            log.exception("walletgate: on_paid handler failed for order %s", order["id"])
            moved = self.store.move(order["id"], [PAID], REVIEW, {
                "review_reason": f"paid, but the on_paid handler failed: {e}", "updated_at": now})
            if moved:
                self._emit("review", moved)
            return
        self.store.move(order["id"], [PAID], DONE, {"updated_at": now})

    def _to_review(self, order, reason, now):
        moved = self.store.move(order["id"], [order["status"]], REVIEW, {"review_reason": reason, "updated_at": now})
        if moved:
            self._emit("review", moved)

    def _emit(self, event, order, strict=False):
        view = self._view(order)
        for handler in self._handlers[event]:
            try:
                self._call(handler, view)
            except Exception:
                if strict:
                    raise
                log.exception("walletgate: %s handler failed for order %s", event, order["id"])

    def _call(self, handler, view):
        result = handler(view)
        if not inspect.isawaitable(result):
            return result
        loop = self._loop
        try:
            running = asyncio.get_running_loop()
        except RuntimeError:
            running = None
        if running is None:
            if loop is not None and loop.is_running():
                return asyncio.run_coroutine_threadsafe(result, loop).result()
            return asyncio.run(result)
        result.close()
        raise WalletgateError("an async handler can't run here: call the a* methods (await gateway.acheck_due()) from async code")

    def _view(self, order):
        coin = COINS[order["coin"]]
        chain = self.all_chains[coin.chain]
        received = int(order.get("received") or 0)
        values = {
            "address": order["address"], "amount": order["amount"], "units": order["units"],
            "memo": urllib.parse.quote(order.get("memo") or ""), "contract": coin.contract,
            "reference": order.get("reference") or "", "chain_id": str(chain.chain_id) if chain.chain_id else "",
        }
        link = coin.link or chain.link
        view = dict(order)
        view.update({
            "symbol": coin.symbol, "chain_name": chain.name, "decimals": coin.decimals, "stable": coin.stable,
            "memo_kind": chain.memo_kind if order.get("memo") else "",
            "payment_uri": (coin.uri or chain.uri).format(**values),
            "wallet_url": link.format(**values) if link else "",
            "explorer_url": chain.explorer.format(address=order["address"]),
            "received_amount": amounts.display(received, coin.decimals),
            "remaining": amounts.remaining(order["units"], received, coin.decimals, coin.places)
            if order["status"] == WAITING and received else "",
            "eta": chain.eta,
        })
        return view

    async def _async(self, fn, *args, **kwargs):
        self._loop = asyncio.get_running_loop()
        return await asyncio.to_thread(fn, *args, **kwargs)

    async def acreate_order(self, *args, **kwargs):
        return await self._async(self.create_order, *args, **kwargs)

    async def aget_order(self, order_id):
        return await self._async(self.get_order, order_id)

    async def acheck_order(self, order_id, force=False):
        return await self._async(self.check_order, order_id, force)

    async def acancel_order(self, order_id, customer_id=None):
        return await self._async(self.cancel_order, order_id, customer_id)

    async def acheck_due(self):
        return await self._async(self.check_due)

    async def aapprove(self, order_id):
        return await self._async(self.approve, order_id)

    async def areject(self, order_id):
        return await self._async(self.reject, order_id)

    async def run(self, every=CHECK_EVERY):
        self._loop = asyncio.get_running_loop()
        while True:
            try:
                await asyncio.to_thread(self.check_due)
            except Exception:
                log.exception("walletgate: watcher pass failed")
            await asyncio.sleep(every)

    def start(self, every=CHECK_EVERY):
        if self._thread and self._thread.is_alive():
            return self._thread
        self._stop.clear()

        def loop():
            while not self._stop.is_set():
                try:
                    self.check_due()
                except Exception:
                    log.exception("walletgate: watcher pass failed")
                self._stop.wait(every)

        self._thread = threading.Thread(target=loop, name="walletgate-watcher", daemon=True)
        self._thread.start()
        return self._thread

    def stop(self):
        self._stop.set()
