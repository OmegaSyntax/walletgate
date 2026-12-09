import json
import logging
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass

from . import _crypto as c
from .errors import ChainError
from .keys import ton_raw

log = logging.getLogger("walletgate")

TON_LOOKBACK = 5 * 86400
TAG_CACHE_SECONDS = 15
RATE_LIMIT_PAUSE = 1.5
INTERNAL_TRANSFER = "0x178d4519"


@dataclass
class Seen:
    total: int = 0
    confirmed: int = 0
    txids: tuple = ()


def http_json(url, body=None, headers=None, timeout=20):
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(url, data, {
        "User-Agent": "walletgate/0.1", "Accept": "application/json",
        **({"Content-Type": "application/json"} if body is not None else {}), **(headers or {}),
    })
    with urllib.request.urlopen(request, timeout=timeout) as response:
        text = response.read().decode()
    return json.loads(text) if text.strip() else None


def http_text(url, headers=None, timeout=20):
    request = urllib.request.Request(url, None, {"User-Agent": "walletgate/0.1", **(headers or {})})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.read().decode()


def memo_matches(comment, memo):
    return bool(memo) and re.sub(r"[^0-9]", "", comment or "") == memo


class Readers:
    def __init__(self, api_keys=None, fetch_json=http_json, fetch_text=http_text, clock=time.time, sleep=time.sleep):
        self.api_keys = api_keys or {}
        self.json = fetch_json
        self.text = fetch_text
        self.clock = clock
        self.sleep = sleep
        self._cache = {}
        self._lock = threading.Lock()

    def read(self, chain, coin, address, memo=None, since=0):
        reader = getattr(self, f"_{chain.reader}", None)
        if reader is None:
            raise ChainError(f"no reader for {chain.reader}")
        return reader(chain, coin, address, memo, since)

    def _each(self, chain, run):
        error = None
        for url in chain.endpoints:
            for attempt in range(2):
                try:
                    return run(url.rstrip("/"))
                except Exception as e:
                    error = e
                    if attempt == 0 and (getattr(e, "code", None) == 429 or "HTTP 429" in str(e)):
                        self.sleep(RATE_LIMIT_PAUSE)
                        continue
                    log.warning("walletgate: %s endpoint %s failed: %r", chain.id, url, e)
                    break
        raise ChainError(f"every {chain.id} endpoint failed, last error: {error!r}")

    def _headers(self, chain, url):
        key = self.api_keys.get(chain.api_key) if chain.api_key else None
        if not key:
            return {}
        if chain.reader == "tron" and "trongrid.io" in url:
            return {"TRON-PRO-API-KEY": key}
        if chain.reader == "ton" and "toncenter.com" in url:
            return {"X-API-Key": key}
        return {}

    def _cached(self, key, load):
        with self._lock:
            hit = self._cache.get(key)
        if hit and self.clock() - hit[0] < TAG_CACHE_SECONDS:
            return hit[1]
        value = load()
        with self._lock:
            self._cache[key] = (self.clock(), value)
        return value

    def _esplora(self, chain, coin, address, memo, since):
        def run(base):
            txs = self.json(f"{base}/address/{address}/txs")
            tip = None
            seen = Seen()
            txids = []
            for tx in txs:
                amount = sum(out["value"] for out in tx["vout"] if out.get("scriptpubkey_address") == address)
                if not amount:
                    continue
                txids.append(tx["txid"])
                seen.total += amount
                status = tx["status"]
                if status.get("confirmed"):
                    if tip is None:
                        tip = int(self.text(f"{base}/blocks/tip/height").strip())
                    if tip - status["block_height"] + 1 >= chain.confirmations:
                        seen.confirmed += amount
            seen.txids = tuple(txids)
            return seen

        return self._each(chain, run)

    def _rpc(self, url, method, params):
        data = self.json(url, {"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
        if not isinstance(data, dict) or data.get("error") or "result" not in data:
            raise ChainError(f"{method}: {data.get('error') if isinstance(data, dict) else data}")
        return data["result"]

    def _evm(self, chain, coin, address, memo, since):
        def run(url):
            def balance(block):
                if coin.contract:
                    call = {"to": coin.contract, "data": "0x70a08231" + address[2:].lower().rjust(64, "0")}
                    return int(self._rpc(url, "eth_call", [call, block]), 16)
                return int(self._rpc(url, "eth_getBalance", [address, block]), 16)

            total = balance("latest")
            if chain.confirm_tag:
                confirmed = balance(chain.confirm_tag)
            else:
                latest = int(self._rpc(url, "eth_blockNumber", []), 16)
                confirmed = balance(hex(latest - max(chain.confirmations, 1) + 1))
            return Seen(total, min(total, confirmed))

        return self._each(chain, run)

    def _tron(self, chain, coin, address, memo, since):
        def run(base):
            headers = self._headers(chain, base)

            def balance(api):
                if not coin.contract:
                    data = self.json(f"{base}/{api}/getaccount", {"address": address, "visible": True}, headers)
                    return int((data or {}).get("balance") or 0)
                call = {
                    "owner_address": address,
                    "contract_address": coin.contract,
                    "function_selector": "balanceOf(address)",
                    "parameter": c.b58decode_check(address)[1:].hex().rjust(64, "0"),
                    "visible": True,
                }
                data = self.json(f"{base}/{api}/triggerconstantcontract", call, headers)
                if not data.get("result", {}).get("result") or not data.get("constant_result"):
                    raise ChainError(f"{api}: {data}")
                return int(data["constant_result"][0] or "0", 16)

            total = balance("wallet")
            confirmed = balance("walletsolidity")
            return Seen(total, min(total, confirmed))

        return self._each(chain, run)

    def _ton(self, chain, coin, address, memo, since):
        if coin.contract:
            return self._ton_jetton(chain, coin, address, memo, since)
        txs = self._cached(("ton", address), lambda: self._ton_transactions(chain, address))
        seen = Seen()
        txids = []
        for tx in txs:
            msg = tx.get("in_msg") or {}
            decoded = (msg.get("message_content") or {}).get("decoded") or {}
            if (
                tx.get("now", 0) < since - 300
                or not msg.get("source")
                or msg.get("bounced")
                or (msg.get("bounce") and (tx.get("description") or {}).get("aborted"))
                or decoded.get("@type") != "text_comment"
                or not memo_matches(decoded.get("comment", ""), memo)
            ):
                continue
            value = int(msg.get("value") or 0)
            seen.total += value
            if tx.get("finality", "finalized") == "finalized" and not tx.get("emulated"):
                seen.confirmed += value
            txids.append(tx["hash"])
        seen.txids = tuple(txids)
        return seen

    def _ton_transactions(self, chain, account):
        def run(base):
            start = int(self.clock()) - TON_LOOKBACK
            query = urllib.parse.urlencode({"account": account, "limit": 256, "sort": "desc", "start_utime": start})
            return self.json(f"{base}/transactions?{query}", None, self._headers(chain, base))["transactions"]

        return self._each(chain, run)

    def _jetton_wallet(self, chain, owner, master):
        key = ("jetton-wallet", owner, master)
        with self._lock:
            if key in self._cache:
                return self._cache[key]
        owner_raw, master_raw = ton_raw(owner).lower(), ton_raw(master).lower()

        def run(base):
            headers = self._headers(chain, base)
            masters = self.json(f"{base}/jetton/masters?{urllib.parse.urlencode({'address': master})}", None, headers)
            code_hash = next(
                (m.get("jetton_wallet_code_hash") for m in masters.get("jetton_masters", [])
                 if str(m.get("address", "")).lower() == master_raw), None)
            if not code_hash:
                raise ChainError("the jetton master is unknown to the indexer")
            query = urllib.parse.urlencode({"owner_address": owner, "jetton_address": master, "limit": 10})
            wallets = self.json(f"{base}/jetton/wallets?{query}", None, headers).get("jetton_wallets", [])
            found = [
                w["address"] for w in wallets
                if str(w.get("jetton", "")).lower() == master_raw and str(w.get("owner", "")).lower() == owner_raw
                and w.get("code_hash") == code_hash
            ]
            if len(found) > 1:
                raise ChainError("more than one jetton wallet claims this owner")
            return found[0] if found else None

        wallet = self._each(chain, run)
        if wallet:
            with self._lock:
                self._cache[key] = wallet
        return wallet

    def _ton_jetton(self, chain, coin, address, memo, since):
        wallet = self._jetton_wallet(chain, address, coin.contract)
        if not wallet:
            return Seen()
        txs = self._cached(("ton", wallet), lambda: self._ton_transactions(chain, wallet))
        seen = Seen()
        txids = []
        for tx in txs:
            msg = tx.get("in_msg") or {}
            decoded = (msg.get("message_content") or {}).get("decoded") or {}
            description = tx.get("description") or {}
            if (
                tx.get("now", 0) < since - 300
                or str(msg.get("opcode", "")).lower() != INTERNAL_TRANSFER
                or decoded.get("@type") != "jetton_internal_transfer"
                or msg.get("bounced")
                or description.get("aborted")
                or not (description.get("compute_ph") or {}).get("success")
                or not memo_matches(_comment(decoded.get("forward_payload")), memo)
            ):
                continue
            amount = decoded.get("amount")
            value = int(amount.get("value") if isinstance(amount, dict) else amount or 0)
            seen.total += value
            if tx.get("finality", "finalized") == "finalized" and not tx.get("emulated"):
                seen.confirmed += value
            txids.append(tx["hash"])
        seen.txids = tuple(txids)
        return seen


def _comment(payload):
    if isinstance(payload, dict):
        if payload.get("@type") == "text_comment":
            return str(payload.get("text", payload.get("comment", "")) or "")
        for value in payload.values():
            found = _comment(value)
            if found:
                return found
    return ""
