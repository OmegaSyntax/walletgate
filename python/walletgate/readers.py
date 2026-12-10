import json
import logging
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass

from decimal import Decimal

from . import _crypto as c
from .chains import FAMILIES
from .errors import ChainError
from .keys import SOLANA_TOKEN_PROGRAM, solana_token_account, ton_raw

log = logging.getLogger("walletgate")

TON_LOOKBACK = 5 * 86400
TAG_CACHE_SECONDS = 15
RATE_LIMIT_PAUSE = 1.5
INTERNAL_TRANSFER = "0x178d4519"
SOLANA_TX_CACHE = 5000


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
        self._solana_txs = {}
        self._lock = threading.Lock()

    def read(self, chain, coin, address, memo=None, since=0, reference=None):
        if chain.reader == "solana":
            return self._solana(chain, coin, address, memo, since, reference)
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

    def _cached(self, key, load, seconds=TAG_CACHE_SECONDS):
        with self._lock:
            hit = self._cache.get(key)
        if hit and self.clock() - hit[0] < seconds:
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

    def _explorer(self, chain, coin, address, memo, since):
        prefix = FAMILIES[chain.family].get("cashaddr")

        def run(endpoint):
            found = re.match(r"^([a-z0-9]+):(https?://.+)$", endpoint)
            if not found:
                raise ChainError(f"write {chain.id} endpoints as <kind>:<url>, e.g. 3xpl:https://sandbox-api.3xpl.com/zcash")
            kind, base = found.group(1), found.group(2).rstrip("/")
            if kind == "bitcore":
                data = self.json(f"{base}/address/{address}/balance")
                confirmed, pending = int(data["confirmed"]), int(data["unconfirmed"])
            elif kind == "blockcypher":
                data = self.json(f"{base}/addrs/{address}/balance")
                confirmed, pending = int(data["balance"]), int(data["unconfirmed_balance"])
            elif kind == "dogechain":
                data = self.json(f"{base}/address/balance/{address}")
                if not data.get("success"):
                    raise ChainError(f"dogechain: {data}")
                scale = Decimal(10) ** coin.decimals
                confirmed, pending = int(Decimal(data["confirmed"]) * scale), int(Decimal(data["unconfirmed"]) * scale)
            elif kind == "haskoin":
                data = self.json(f"{base}/address/{prefix + ':' if prefix else ''}{address}/balance")
                confirmed, pending = int(data["confirmed"]), int(data["unconfirmed"])
            elif kind == "3xpl":
                data = self.json(f"{base}/address/{address}?data=balances")
                balances = ((data or {}).get("data") or {}).get("balances") or {}
                confirmed = sum(int(v.get("balance") or 0) for module in balances.values() for v in module.values())
                pending = 0
            else:
                raise ChainError(f"unknown explorer kind {kind!r}, use bitcore, blockcypher, dogechain, haskoin or 3xpl")
            return Seen(confirmed + max(pending, 0), confirmed)

        return self._each(chain, run)

    def _solana(self, chain, coin, address, memo, since, reference):
        account = solana_token_account(address, coin.contract) if coin.contract else address
        signatures = self._cached(("sol-sigs", account), lambda: self._each(
            chain, lambda url: self._rpc(url, "getSignaturesForAddress", [account, {"limit": 100, "commitment": "confirmed"}])))
        seen = Seen()
        txids = []
        for item in signatures:
            signature = item["signature"]
            when = item.get("blockTime")
            if signature in txids or item.get("err") is not None or (when is not None and when < since - 300):
                continue
            tx = self._solana_tx(chain, signature)
            if not tx or (tx.get("meta") or {}).get("err") is not None or not solana_matches(tx, reference, memo):
                continue
            value = solana_received(tx, address, coin)
            if value <= 0:
                continue
            seen.total += value
            if item.get("confirmationStatus") == "finalized":
                seen.confirmed += value
            txids.append(signature)
        seen.txids = tuple(txids)
        return seen

    def _solana_tx(self, chain, signature):
        with self._lock:
            if signature in self._solana_txs:
                return self._solana_txs[signature]
        tx = self._each(chain, lambda url: self._rpc(url, "getTransaction", [
            signature, {"encoding": "jsonParsed", "maxSupportedTransactionVersion": 1, "commitment": "confirmed"}]))
        if tx:
            with self._lock:
                if len(self._solana_txs) >= SOLANA_TX_CACHE:
                    self._solana_txs.pop(next(iter(self._solana_txs)))
                self._solana_txs[signature] = tx
        return tx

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


def _solana_keys(tx):
    keys = ((tx.get("transaction") or {}).get("message") or {}).get("accountKeys") or []
    return [k.get("pubkey") if isinstance(k, dict) else k for k in keys]


def solana_matches(tx, reference, memo):
    if reference and reference in _solana_keys(tx):
        return True
    if not memo:
        return False
    message = (tx.get("transaction") or {}).get("message") or {}
    inner = [i for group in ((tx.get("meta") or {}).get("innerInstructions") or []) for i in group.get("instructions", [])]
    for instruction in (message.get("instructions") or []) + inner:
        parsed = instruction.get("parsed")
        if instruction.get("program") == "spl-memo" and isinstance(parsed, str) and memo_matches(parsed, memo):
            return True
    return False


def solana_received(tx, owner, coin):
    meta = tx.get("meta") or {}
    if not coin.contract:
        keys = _solana_keys(tx)
        if owner not in keys:
            return 0
        i = keys.index(owner)
        return int(meta["postBalances"][i]) - int(meta["preBalances"][i])

    def balances(name):
        return {
            b["accountIndex"]: int((b.get("uiTokenAmount") or {}).get("amount") or 0)
            for b in meta.get(name) or []
            if b.get("mint") == coin.contract and b.get("owner") == owner
            and b.get("programId", SOLANA_TOKEN_PROGRAM) == SOLANA_TOKEN_PROGRAM
        }

    before = balances("preTokenBalances")
    return sum(amount - before.get(i, 0) for i, amount in balances("postTokenBalances").items())


def _comment(payload):
    if isinstance(payload, dict):
        if payload.get("@type") == "text_comment":
            return str(payload.get("text", payload.get("comment", "")) or "")
        for value in payload.values():
            found = _comment(value)
            if found:
                return found
    return ""
