import re

import pytest

from conftest import VECTORS
from test_readers import readers
from walletgate import CHAINS, COINS, Seen
from walletgate import _crypto as c
from walletgate.keys import AccountKey, SolanaAddress
from walletgate.keys import SOLANA_TOKEN_PROGRAM, solana_token_account

MERCHANT = "HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk"
USDC = COINS["usdcsol"].contract
REFERENCE = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM"
ATA = VECTORS["solana"]["usdc_token_account"]
NOW = 2_000_000_000


@pytest.mark.parametrize("text", VECTORS["solana"]["good"])
def test_solana_addresses_accepted(text):
    assert SolanaAddress(text).address() == text


@pytest.mark.parametrize("item", VECTORS["solana"]["bad"], ids=lambda i: i["error"])
def test_solana_addresses_refused(item):
    with pytest.raises(ValueError):
        SolanaAddress(item["input"])


def test_single_type_coins_have_plain_labels():
    keys = {(k["family"], k["kind"]): k["key"] for k in VECTORS["keys"]}
    assert AccountKey(keys[("doge", "p2pkh")], "doge").label == "Dogecoin"
    assert AccountKey(keys[("bch", "p2pkh")], "bch").label == "Bitcoin Cash"
    assert AccountKey(keys[("btc", "p2pkh")], "btc").label == "Bitcoin (Legacy)"


def test_explorer_endpoints_of_every_kind():
    r, http = readers({
        "bitcore.io/api/DOGE": RuntimeError("down"),
        "blockcypher.com": {"balance": 500, "unconfirmed_balance": 250, "total_received": 900},
    })
    assert r.read(CHAINS["doge"], COINS["doge"], "DBus3bamQjgJULBJtYXpEzDWQRwF5iwxgC") == Seen(750, 500)

    r, _ = readers({"dogechain.info": {"success": 1, "confirmed": "1.5", "unconfirmed": "-0.2"}})
    doge = CHAINS["doge"].__class__(**{**CHAINS["doge"].__dict__, "endpoints": ("dogechain:https://dogechain.info/api/v1",)})
    assert r.read(doge, COINS["doge"], "D1") == Seen(150_000_000, 150_000_000)

    r, http = readers({"bitcore.io/api/BCH": RuntimeError("down"), "haskoin.com": {"confirmed": 7, "unconfirmed": 3}})
    assert r.read(CHAINS["bch"], COINS["bch"], "qqyx49mu0kkn9ftfj6hje6g2wfer34yfnq5tahq3q6") == Seen(10, 7)
    assert http.calls[-1][0] == "https://api.haskoin.com/bch/address/bitcoincash:qqyx49mu0kkn9ftfj6hje6g2wfer34yfnq5tahq3q6/balance"

    r, _ = readers({"3xpl.com": {"data": {"balances": {"zcash-main": {"zcash": {"balance": "12345"}}}}}})
    assert r.read(CHAINS["zec"], COINS["zec"], "t1XVXWCvpMgBvUaed4XDqWtgQgJSu1Ghz7F") == Seen(12345, 12345)

    r, _ = readers({"3xpl.com": {"data": {"balances": {}}}})
    assert r.read(CHAINS["zec"], COINS["zec"], "t1XVXWCvpMgBvUaed4XDqWtgQgJSu1Ghz7F") == Seen(0, 0)


def token_tx(delta, mint=USDC, keys=(), memo=None, err=None, owner=MERCHANT):
    instructions = [{"program": "spl-token", "parsed": {"type": "transferChecked"}}]
    if memo:
        instructions.append({"program": "spl-memo", "parsed": memo})
    return {
        "transaction": {"message": {"accountKeys": [{"pubkey": k} for k in ("Payer", ATA, *keys)], "instructions": instructions}},
        "meta": {
            "err": err,
            "preTokenBalances": [{"accountIndex": 1, "mint": mint, "owner": owner, "programId": SOLANA_TOKEN_PROGRAM, "uiTokenAmount": {"amount": "1000"}}],
            "postTokenBalances": [{"accountIndex": 1, "mint": mint, "owner": owner, "programId": SOLANA_TOKEN_PROGRAM, "uiTokenAmount": {"amount": str(1000 + delta)}}],
        },
    }


def test_solana_token_account_is_the_associated_one():
    assert solana_token_account(MERCHANT, USDC) == ATA


def solana_rpc(signatures, txs):
    def rpc(url, body):
        method, params = body["method"], body["params"]
        if method == "getSignaturesForAddress":
            return {"result": signatures.get(params[0], [])}
        if method == "getTransaction":
            return {"result": txs.get(params[0])}
        raise AssertionError(method)

    return rpc


def test_solana_tokens_match_by_reference_or_memo_only():
    signatures = {ATA: [
        {"signature": "s1", "blockTime": NOW, "err": None, "confirmationStatus": "finalized"},
        {"signature": "s2", "blockTime": None, "err": None, "confirmationStatus": "confirmed"},
        {"signature": "s3", "blockTime": NOW, "err": None, "confirmationStatus": "finalized"},
        {"signature": "s4", "blockTime": NOW, "err": {"InstructionError": [0, "x"]}, "confirmationStatus": "finalized"},
        {"signature": "s5", "blockTime": NOW - 10_000, "err": None, "confirmationStatus": "finalized"},
        {"signature": "s6", "blockTime": NOW, "err": None, "confirmationStatus": "finalized"},
        {"signature": "s7", "blockTime": NOW, "err": None, "confirmationStatus": "finalized"},
    ]}
    txs = {
        "s1": token_tx(4_000_000, keys=(REFERENCE,)),
        "s2": token_tx(1_000_000, memo="order 12345678"),
        "s3": token_tx(9_000_000, memo="87654321"),
        "s4": token_tx(9_000_000, keys=(REFERENCE,)),
        "s5": token_tx(9_000_000, keys=(REFERENCE,)),
        "s6": token_tx(9_000_000, keys=(REFERENCE,), mint="FakeUSDCmint1111111111111111111111111111111"),
        "s7": token_tx(-500, keys=(REFERENCE,)),
    }
    r, http = readers({"solana-rpc.publicnode.com": solana_rpc(signatures, txs)}, now=NOW)
    seen = r.read(CHAINS["solana"], COINS["usdcsol"], MERCHANT, "12345678", NOW - 60, REFERENCE)
    assert (seen.total, seen.confirmed, seen.txids) == (5_000_000, 4_000_000, ("s1", "s2"))
    asked = [b["params"][0] for _, b, _ in http.calls if b["method"] == "getSignaturesForAddress"]
    assert asked == [ATA]

    r.read(CHAINS["solana"], COINS["usdcsol"], MERCHANT, "12345678", NOW - 60, REFERENCE)
    fetched = [b["params"][0] for _, b, _ in http.calls if b["method"] == "getTransaction"]
    assert len(fetched) == len(set(fetched))


def test_solana_native_sol_counts_the_merchant_balance_change():
    tx = {
        "transaction": {"message": {"accountKeys": [{"pubkey": "Payer"}, {"pubkey": MERCHANT}, {"pubkey": REFERENCE}], "instructions": []}},
        "meta": {"err": None, "preBalances": [10_000_000, 5], "postBalances": [1_000_000, 8_000_005]},
    }
    signatures = {MERCHANT: [{"signature": "sol1", "blockTime": NOW, "err": None, "confirmationStatus": "confirmed"}]}
    r, _ = readers({"solana-rpc.publicnode.com": solana_rpc(signatures, {"sol1": tx})}, now=NOW)
    seen = r.read(CHAINS["solana"], COINS["sol"], MERCHANT, "11111111", NOW, REFERENCE)
    assert (seen.total, seen.confirmed) == (8_000_000, 0)


def test_solana_without_payments_reads_zero():
    r, http = readers({"solana-rpc.publicnode.com": solana_rpc({}, {})}, now=NOW)
    assert r.read(CHAINS["solana"], COINS["usdtsol"], MERCHANT, "12345678", NOW, REFERENCE) == Seen()


def test_solana_order_carries_reference_and_solana_pay_link(make_gateway, reader):
    gateway = make_gateway(addresses={"solana": MERCHANT}, chains="solana")
    order = gateway.create_order(usd=5, coin="usdcsol", ref="r", customer_id="7")
    assert order["address"] == MERCHANT and re.fullmatch(r"\d{8}", order["memo"])
    assert len(c.b58decode(order["reference"])) == 32
    assert order["memo_kind"] == "comment"
    assert order["payment_uri"] == (f"solana:{MERCHANT}?amount=5.00&spl-token={USDC}"
                                    f"&reference={order['reference']}&memo={order['memo']}")
    reader.seen = Seen(5_000_000, 5_000_000)
    assert gateway.check_order(order["id"], force=True)["status"] in ("paid", "done")
    assert reader.references[-1] == order["reference"]


def test_new_evm_chains_share_the_evm_key(make_gateway):
    gateway = make_gateway(chains="hyperevm monad arc robinhood")
    assert [c["chain"] for c in gateway.list_chains()] == ["hyperevm", "monad", "arc", "robinhood"]
