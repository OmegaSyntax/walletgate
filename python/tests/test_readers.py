import dataclasses

from walletgate import CHAINS, COINS, Readers

ADDR = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94"
TON = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY"
TON_RAW = "0:335996BA9CCE6625EBFDD7019CED50927C1A08B1846A289A55EFC37C01D77DF9"
MASTER_RAW = "0:B113A994B5024A16719F69139328EB759596C38A25F59028B146FECDC3621DFE"
JW = "0:6EFB0BD604FA338AD3293BDC43BE2D7F9DF0B89DE6F08FCD5FEB99849DA6A9D9"


class Http:
    def __init__(self, routes):
        self.routes = routes
        self.calls = []

    def json(self, url, body=None, headers=None):
        self.calls.append((url, body, headers))
        for key, value in self.routes.items():
            if key in url:
                result = value(url, body) if callable(value) else value
                if isinstance(result, Exception):
                    raise result
                return result
        raise AssertionError(f"unexpected request {url} {body}")

    def text(self, url, headers=None):
        return str(self.json(url))


def readers(routes, now=2_000_000_000, keys=None):
    http = Http(routes)
    return Readers(keys or {}, fetch_json=http.json, fetch_text=http.text, clock=lambda: now), http


def test_evm_token_balance_at_confirmations():
    def rpc(url, body):
        method, params = body["method"], body["params"]
        if method == "eth_blockNumber":
            return {"result": hex(1000)}
        assert method == "eth_call" and params[0]["to"] == COINS["usdtbep"].contract
        assert params[0]["data"] == "0x70a08231" + ADDR[2:].lower().rjust(64, "0")
        return {"result": hex(7 if params[1] == "latest" else 5)}

    r, http = readers({"bsc-dataseed": rpc})
    seen = r.read(CHAINS["bsc"], COINS["usdtbep"], ADDR)
    assert (seen.total, seen.confirmed) == (7, 5)
    assert any(b and b["params"] and b["params"][-1] == hex(1000 - 15 + 1) for _, b, _ in http.calls)


def test_evm_falls_back_to_next_endpoint_and_uses_confirm_tag():
    def rpc(url, body):
        assert body["params"][1] in ("latest", "safe")
        return {"result": hex(9 if body["params"][1] == "latest" else 4)}

    chain = dataclasses.replace(CHAINS["base"], confirm_tag="safe")
    r, http = readers({"base-rpc.publicnode.com": RuntimeError("down"), "mainnet.base.org": rpc})
    seen = r.read(chain, COINS["ethbase"], ADDR)
    assert (seen.total, seen.confirmed) == (9, 4)


def test_esplora_counts_confirmations():
    txs = [
        {"txid": "a", "vout": [{"scriptpubkey_address": "bc1qx", "value": 1000}], "status": {"confirmed": True, "block_height": 100}},
        {"txid": "b", "vout": [{"scriptpubkey_address": "bc1qx", "value": 500}, {"scriptpubkey_address": "other", "value": 9}], "status": {"confirmed": False}},
        {"txid": "c", "vout": [{"scriptpubkey_address": "other", "value": 7}], "status": {"confirmed": True, "block_height": 99}},
    ]
    r, _ = readers({"/address/bc1qx/txs": txs, "/blocks/tip/height": 100})
    seen = r.read(CHAINS["btc"], COINS["btc"], "bc1qx")
    assert (seen.total, seen.confirmed, seen.txids) == (1500, 1000, ("a", "b"))


def test_tron_token_and_trx():
    def trigger(url, body):
        assert body["contract_address"] == COINS["usdttrc"].contract and body["function_selector"] == "balanceOf(address)"
        return {"result": {"result": True}, "constant_result": [hex(30 if "/wallet/" in url else 20)[2:].rjust(64, "0")]}

    r, _ = readers({"triggerconstantcontract": trigger, "/wallet/getaccount": {"balance": 70}, "/walletsolidity/getaccount": {}})
    usdt = r.read(CHAINS["tron"], COINS["usdttrc"], "TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH")
    assert (usdt.total, usdt.confirmed) == (30, 20)
    trx = r.read(CHAINS["tron"], COINS["trx"], "TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH")
    assert (trx.total, trx.confirmed) == (70, 0)


def test_tron_sends_api_key_only_to_trongrid():
    seen_headers = []

    def account(url, body):
        seen_headers.append((url, dict(http.calls[-1][2] or {})))
        return {"balance": 1}

    chain = dataclasses.replace(CHAINS["tron"], endpoints=("https://api.trongrid.io",))
    r, http = readers({"getaccount": account}, keys={"trongrid": "secret"})
    r.read(chain, COINS["trx"], "TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH")
    assert seen_headers and all(h == {"TRON-PRO-API-KEY": "secret"} for _, h in seen_headers)


def ton_tx(hash_, comment, value, now=2_000_000_000, **extra):
    msg = {"source": "0:AA", "value": str(value), "bounced": False, "bounce": False,
           "message_content": {"decoded": {"@type": "text_comment", "comment": comment}}}
    msg.update(extra.pop("msg", {}))
    tx = {"hash": hash_, "now": now, "finality": "finalized", "emulated": False, "in_msg": msg, "description": {"aborted": False}}
    tx.update(extra)
    return tx


def test_ton_comments_spam_and_bounces():
    txs = [
        ton_tx("ok", "#12345678", 2_000_000_000),
        ton_tx("spam", "12345678", 1),
        ton_tx("pending", "12345678", 5, finality="pending"),
        ton_tx("other", "87654321", 9_000_000_000),
        ton_tx("bounced", "12345678", 9, msg={"bounced": True}),
        ton_tx("bounced back", "12345678", 9, msg={"bounce": True}, description={"aborted": True}),
        ton_tx("outgoing", "12345678", 9, msg={"source": None}),
        ton_tx("old", "12345678", 9, now=1_000_000_000),
        ton_tx("binary", "12345678", 9, msg={"message_content": {"decoded": {"@type": "binary_comment"}}}),
    ]
    r, http = readers({"/transactions?": {"transactions": txs}})
    seen = r.read(CHAINS["ton"], COINS["ton"], TON, "12345678", since=1_999_999_000)
    assert (seen.total, seen.confirmed) == (2_000_000_006, 2_000_000_001)
    assert seen.txids == ("ok", "spam", "pending")
    r.read(CHAINS["ton"], COINS["ton"], TON, "87654321", since=0)
    assert len(http.calls) == 1


def jetton_tx(hash_, comment, amount, opcode="0x178d4519", aborted=False, success=True, now=2_000_000_000):
    return {
        "hash": hash_, "now": now, "finality": "finalized", "emulated": False,
        "description": {"aborted": aborted, "compute_ph": {"success": success}},
        "in_msg": {"source": "0:BB", "opcode": opcode, "bounced": False, "message_content": {"decoded": {
            "@type": "jetton_internal_transfer", "amount": {"@type": "var_uint", "value": str(amount)},
            "forward_payload": {"@type": "second_from_either", "value": {"@type": "text_comment", "text": comment}}}}},
    }


def test_ton_jetton_reads_the_canonical_wallet_only():
    masters = {"jetton_masters": [{"address": MASTER_RAW, "jetton_wallet_code_hash": "GOOD"}]}
    wallets = {"jetton_wallets": [
        {"address": JW, "owner": TON_RAW, "jetton": MASTER_RAW, "code_hash": "GOOD"},
        {"address": "0:FAKE", "owner": TON_RAW, "jetton": MASTER_RAW, "code_hash": "EVIL"},
    ]}
    txs = [
        jetton_tx("ok", "12345678", 4_000_000),
        jetton_tx("aborted", "12345678", 9_000_000, aborted=True),
        jetton_tx("failed", "12345678", 9_000_000, success=False),
        jetton_tx("wrong op", "12345678", 9_000_000, opcode="0x7362d09c"),
        jetton_tx("other memo", "11111111", 9_000_000),
    ]

    def transactions(url, body):
        assert "account=" + JW.replace(":", "%3A") in url
        return {"transactions": txs}

    r, _ = readers({"/jetton/masters": masters, "/jetton/wallets": wallets, "/transactions?": transactions})
    seen = r.read(CHAINS["ton"], COINS["usdtton"], TON, "12345678", since=0)
    assert (seen.total, seen.confirmed, seen.txids) == (4_000_000, 4_000_000, ("ok",))


def test_ton_jetton_without_wallet_yet_reads_zero():
    masters = {"jetton_masters": [{"address": MASTER_RAW, "jetton_wallet_code_hash": "GOOD"}]}
    r, _ = readers({"/jetton/masters": masters, "/jetton/wallets": {"jetton_wallets": []}})
    assert r.read(CHAINS["ton"], COINS["usdtton"], TON, "12345678").total == 0


def test_rate_limited_endpoint_is_retried_once():
    import urllib.error

    state = {"calls": 0}

    def rpc(url, body):
        state["calls"] += 1
        if state["calls"] == 1:
            raise urllib.error.HTTPError(url, 429, "Too Many Requests", {}, None)
        return {"result": "0x3"}

    pauses = []
    http = Http({"base-rpc.publicnode.com": rpc})
    r = Readers({}, fetch_json=http.json, fetch_text=http.text, clock=lambda: 0, sleep=pauses.append)
    seen = r.read(dataclasses.replace(CHAINS["base"], confirm_tag="safe"), COINS["ethbase"], ADDR)
    assert (seen.total, pauses) == (3, [1.5])


def test_prices_fall_back_and_cache():
    from walletgate import PriceError
    from walletgate.rates import Rates

    calls = []

    def fetch(url):
        calls.append(url)
        if "coinbase" in url:
            raise RuntimeError("down")
        if "coingecko" in url:
            return {"the-open-network": {"usd": 7.5e-1}}
        raise AssertionError(url)

    now = [0]
    rates = Rates(fetch_json=fetch, clock=lambda: now[0])
    assert rates.usd(COINS["ton"]) == "0.75"
    assert rates.usd(COINS["ton"]) == "0.75" and len(calls) == 2
    now[0] = 61
    assert rates.usd(COINS["ton"]) == "0.75" and len(calls) == 4
    assert not any("binance" in u for u in calls)
    mnt = Rates(fetch_json=lambda url: {"mantle": {"usd": 0}}, clock=lambda: 0)
    try:
        mnt.usd(COINS["mnt"])
        raise AssertionError("a zero price must not be used")
    except PriceError:
        pass
