import threading

import pytest

from conftest import EVM_KEY, TON_ADDRESS, TRON_KEY, VECTORS, FakeRates, FakeReader
from walletgate import ChainError, ConfigError, Gateway, LimitError, OrderError, Seen

LIFE = VECTORS["lifecycle"]
COIN_FOR = {(True, "A"): "usdtpol", (True, "B"): "usdtton", (False, "A"): "trx", (False, "B"): "ton"}


def run_scenario(make_gateway, clock, reader, scenario, model):
    events = []
    handler = {"mode": scenario.get("handler", "ok")}
    gateway = make_gateway(order_minutes=LIFE["order_minutes"], tolerance_percent=LIFE["tolerance"])

    def on_paid(order):
        events.append("paid")
        if handler["mode"] == "fail":
            raise RuntimeError("delivery failed")

    gateway.on_paid(on_paid)
    for name in ("detected", "partial", "expired", "review"):
        gateway.on(name, lambda order, name=name: events.append(name))
    start = clock.now
    coin = COIN_FOR[(scenario.get("stable", True), model)]
    order = gateway.create_order(4, coin, customer_id="c1")
    gateway.store.update(order["id"], {"units": LIFE["units"], "amount": "4.00"})
    for step in scenario["steps"]:
        clock.now = start + step["t"]
        events.clear()
        if "handler" in step:
            handler["mode"] = step["handler"]
        action = step.get("action", "check")
        if action == "check":
            reader.seen = Seen(int(step["total"]), int(step["confirmed"]))
            gateway._process(order["id"])
        elif action == "cancel":
            assert gateway.cancel_order(order["id"], "c1") is step["result"]
        elif action == "approve":
            assert (gateway.approve(order["id"]) is not None) is step.get("result", True)
        elif action == "reject":
            assert (gateway.reject(order["id"]) is not None) is step.get("result", True)
        view = gateway.get_order(order["id"])
        where = f"{scenario['name']} at t={step['t']}"
        assert view["status"] == step["status"], where
        assert events == step["events"], where
        if "late" in step:
            assert view["late"] is step["late"], where
        if "remaining" in step:
            assert view["remaining"] == step["remaining"], where


@pytest.mark.parametrize("model", ["A", "B"])
@pytest.mark.parametrize("scenario", LIFE["scenarios"], ids=lambda s: s["name"])
def test_scenarios(make_gateway, clock, reader, scenario, model):
    run_scenario(make_gateway, clock, reader, scenario, model)


def test_order_fields(make_gateway):
    gateway = make_gateway()
    order = gateway.create_order("4", "usdtbep", ref="user42:month", customer_id=42)
    assert order["amount"] == "4.00" and order["units"] == "4000000000000000000"
    assert order["index"] == 1 and order["address"] == "0x" + order["address"][2:]
    assert order["memo"] is None and order["memo_kind"] == ""
    assert order["status"] == "waiting" and order["customer_id"] == "42"
    assert order["explorer_url"] == f"https://bscscan.com/address/{order['address']}"
    # EIP-681 links carry the chain id, so a wallet that scans them picks BNB Smart Chain and the token by itself.
    assert order["payment_uri"] == (f"ethereum:0x55d398326f99059fF775485246999027B3197955@56/transfer"
                                    f"?address={order['address']}&uint256=4000000000000000000")
    bnb = gateway.create_order(4, "bnb", customer_id=46)
    assert bnb["payment_uri"] == f"ethereum:{bnb['address']}@56?value={bnb['units']}"
    ton = gateway.create_order(4, "ton", customer_id=43)
    assert ton["memo_kind"] == "comment" and len(ton["memo"]) == 8 and ton["address"] == TON_ADDRESS
    assert ton["amount"] == "2.000" and ton["units"] == "2000000000" and ton["rate"] == "2"
    assert ton["payment_uri"] == f"ton://transfer/{TON_ADDRESS}?amount=2000000000&text={ton['memo']}"
    jetton = gateway.create_order(4, "usdtton", customer_id=44)
    assert "jetton=EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs" in jetton["wallet_url"]
    btc = gateway.create_order(4, "btc", customer_id=45)
    assert btc["payment_uri"] == f"bitcoin:{btc['address']}?amount={btc['amount']}"
    assert btc["address"].startswith("bc1q")


def test_fresh_addresses_skip_funded_ones(make_gateway, reader):
    gateway = make_gateway()
    account = gateway.accounts["evm"]
    reader.funded = {account.address(1), account.address(2)}
    order = gateway.create_order(4, "usdtbep")
    assert order["index"] == 3 and order["address"] == account.address(3)
    assert gateway.create_order(4, "usdcpol")["index"] == 4


def test_unreachable_chain_refuses_the_order(make_gateway, reader):
    gateway = make_gateway()
    reader.fail = True
    with pytest.raises(ChainError):
        gateway.create_order(4, "usdtbep")
    assert gateway.create_order(4, "ton")["memo"]


def test_one_open_order_per_customer_and_daily_limit(make_gateway, clock):
    gateway = make_gateway()
    first = gateway.create_order(4, "usdtbep", ref="a", customer_id="u")
    assert gateway.create_order(4, "usdtbep", ref="a", customer_id="u")["id"] == first["id"]
    second = gateway.create_order(4, "usdcbep", ref="a", customer_id="u")
    assert second["id"] != first["id"]
    assert gateway.get_order(first["id"])["status"] == "cancelled"
    for _ in range(8):
        gateway.create_order(4, "usdtpol" if _ % 2 else "usdcpol", customer_id="u")
    with pytest.raises(LimitError):
        gateway.create_order(4, "usdtbep", customer_id="u")
    clock.now += 86401
    gateway.create_order(4, "usdtbep", customer_id="u")


def test_reuse_needs_ten_minutes_left(make_gateway, clock):
    gateway = make_gateway(order_minutes=15)
    first = gateway.create_order(4, "usdtbep", customer_id="u")
    clock.now += 6 * 60
    assert gateway.create_order(4, "usdtbep", customer_id="u")["id"] != first["id"]


def test_untrusted_input_is_refused(make_gateway):
    gateway = make_gateway()
    for usd in (0, -1, "abc", "1e9", "nan", None):
        with pytest.raises(OrderError):
            gateway.create_order(usd, "usdtbep")
    for coin in ("nope", "../usdtbep", None, 5):
        with pytest.raises(OrderError):
            gateway.create_order(4, coin)
    with pytest.raises(OrderError):
        gateway.create_order(4, "usdtbep", ref="x" * 300)
    for bad in ("", "zz", "../../etc", None, 5, "0" * 25):
        assert gateway.get_order(bad) is None and gateway.check_order(bad) is None


def test_manual_checks_are_throttled(make_gateway, clock, reader):
    gateway = make_gateway()
    order = gateway.create_order(4, "ton")
    reader.calls.clear()
    gateway.check_order(order["id"])
    gateway.check_order(order["id"])
    assert len(reader.calls) == 1
    clock.now += 10
    gateway.check_order(order["id"])
    assert len(reader.calls) == 2


def test_check_order_reports_endpoint_errors(make_gateway, reader):
    gateway = make_gateway()
    order = gateway.create_order(4, "ton")
    reader.fail = True
    view = gateway.check_order(order["id"])
    assert view["status"] == "waiting" and "endpoint down" in view["check_error"]


def test_cancel_only_by_owner(make_gateway):
    gateway = make_gateway()
    order = gateway.create_order(4, "ton", customer_id="me")
    assert gateway.cancel_order(order["id"], "you") is False
    assert gateway.cancel_order(order["id"], "me") is True
    assert gateway.cancel_order(order["id"], "me") is False


def test_check_due_watches_lapsed_orders_every_tenth_pass(make_gateway, clock, reader):
    gateway = make_gateway()
    order = gateway.create_order(4, "usdtton")
    clock.now += 7201
    gateway.check_due()
    assert gateway.get_order(order["id"])["status"] == "expired"
    reader.seen = Seen(4_000_000, 4_000_000)
    for _ in range(9):
        gateway.check_due()
    assert gateway.get_order(order["id"])["status"] == "expired"
    gateway.check_due()
    assert gateway.get_order(order["id"])["status"] == "done"


def test_on_paid_fires_exactly_once_with_concurrent_watchers(tmp_path, clock):
    store_url = f"sqlite:///{tmp_path / 'race.db'}"
    paid = []
    lock = threading.Lock()

    def on_paid(order):
        with lock:
            paid.append(order["id"])

    reader = FakeReader()
    gateways = [
        Gateway(keys={"evm": EVM_KEY}, store=store_url, readers=reader, rates=FakeRates(), clock=clock, on_paid=on_paid)
        for _ in range(4)
    ]
    orders = [gateways[0].create_order(4, "usdtbep")["id"] for _ in range(5)]
    reader.seen = Seen(4 * 10**18, 4 * 10**18)
    barrier = threading.Barrier(16)

    def work(gateway):
        barrier.wait()
        for order_id in orders:
            gateway._process(order_id)

    threads = [threading.Thread(target=work, args=(gateways[i % 4],)) for i in range(16)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(paid) == sorted(orders)
    assert all(gateways[0].get_order(o)["status"] == "done" for o in orders)


def test_memo_collisions_are_retried(make_gateway, monkeypatch):
    gateway = make_gateway()
    values = iter([5, 5, 5, 6])
    monkeypatch.setattr("walletgate.gateway.secrets.randbelow", lambda n: next(values))
    first = gateway.create_order(4, "ton")
    second = gateway.create_order(4, "usdtton")
    assert first["memo"] == "10000005" and second["memo"] == "10000006"


def test_config_errors_are_clear():
    with pytest.raises(ConfigError) as e:
        Gateway(keys={"evm": "xprv9s21ZrQH143K3QTDL4LXw2F7HEK3wJUD2nW2nRk4stbPy6cq3jPPqjiChkVvvNKmPGJxWUtg6LnF5kejMRNNU3TGtRBeJgk33yuGBxrMPHi"}, store="memory:")
    assert "WALLETGATE_EVM_KEY" in str(e.value)
    with pytest.raises(ConfigError) as e:
        Gateway(keys={"evm": EVM_KEY}, chains="bsc nochain", coins="usdtbep fake", store="memory:")
    assert "nochain" in str(e.value) and "fake" in str(e.value)
    with pytest.raises(ConfigError):
        Gateway(addresses={"ton": "EQAPFyIwffTZLTX-3G6NWyiPMCPclwOtdus0vgD_xs32eUKA"}, store="memory:")


def test_chain_and_coin_selection(make_gateway):
    gateway = make_gateway(chains="ton bsc", coins="usdtbep ton usdtpol")
    assert [c["chain"] for c in gateway.list_chains()] == ["ton", "bsc"]
    assert [c["id"] for c in gateway.list_chains()[0]["coins"]] == ["ton"]
    with pytest.raises(OrderError):
        gateway.create_order(4, "usdtpol")
    full = make_gateway()
    assert [c["chain"] for c in full.list_chains()][:3] == ["tron", "bsc", "polygon"]
    assert "ltc" not in [c["chain"] for c in full.list_chains()]


def test_from_env(reader, clock):
    env = {
        "WALLETGATE_EVM_KEY": EVM_KEY, "WALLETGATE_TRON_KEY": TRON_KEY, "WALLETGATE_TON_ADDRESS": TON_ADDRESS,
        "WALLETGATE_CHAINS": "bsc,tron", "WALLETGATE_ORDER_MINUTES": "30", "WALLETGATE_TOLERANCE_PERCENT": "0.5",
        "WALLETGATE_BSC_API": "https://a.example https://b.example", "WALLETGATE_BSC_CONFIRMATIONS": "20",
        "WALLETGATE_TRONGRID_API_KEY": "k", "WALLETGATE_STORE": "memory:",
    }
    gateway = Gateway.from_env(env, readers=reader, clock=clock)
    assert list(gateway.chains) == ["bsc", "tron"]
    assert gateway.order_minutes == 30 and gateway.tolerance_bp == 50
    assert gateway.chains["bsc"].endpoints == ("https://a.example", "https://b.example")
    assert gateway.chains["bsc"].confirmations == 20
    assert gateway.chains["tron"].endpoints[0] == "https://api.trongrid.io"


def test_self_check_shows_index_zero(make_gateway):
    rows = {r["family"]: r["address"] for r in make_gateway().self_check()}
    assert rows["evm"] == "0x9858EfFD232B4033E47d90003D41EC34EcaEda94"
    assert rows["tron"] == "TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH"
    assert rows["btc"] == "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu"
    assert rows["ton"] == TON_ADDRESS


def test_export_paid_lists_public_data_only(make_gateway, reader):
    gateway = make_gateway()
    paid = gateway.create_order(4, "usdtbep")
    gateway.create_order(4, "usdtbep")
    reader.seen = Seen(4 * 10**18, 4 * 10**18)
    gateway._process(paid["id"])
    rows = gateway.export_paid("bsc")
    assert rows == [{"order_id": paid["id"], "index": paid["index"], "address": paid["address"], "coin": "usdtbep",
                     "status": "done", "received": str(4 * 10**18), "account": paid["account"]}]


def test_async_handlers_and_methods(make_gateway, reader):
    import asyncio

    gateway = make_gateway()
    seen = []

    async def on_paid(order):
        await asyncio.sleep(0)
        seen.append(order["status"])

    gateway.on_paid(on_paid)

    async def main():
        order = await gateway.acreate_order(4, "ton")
        reader.seen = Seen(2 * 10**9, 2 * 10**9)
        await gateway.acheck_due()
        return await gateway.aget_order(order["id"])

    assert asyncio.run(main())["status"] == "done"
    assert seen == ["paid"]


def test_background_thread_watcher(make_gateway, reader):
    gateway = make_gateway()
    done = threading.Event()
    gateway.on_paid(lambda order: done.set())
    gateway.create_order(4, "ton")
    reader.seen = Seen(2 * 10**9, 2 * 10**9)
    gateway.start(every=0.05)
    assert done.wait(5)
    gateway.stop()


def test_every_evm_payment_link_names_its_chain():
    from walletgate.chains import CHAINS, COINS
    for coin in COINS.values():
        chain = CHAINS[coin.chain]
        if chain.family != "evm":
            continue
        uri = coin.uri or chain.uri
        assert f"@{{chain_id}}" in uri and chain.chain_id, coin.id
        assert uri.startswith("ethereum:{contract}@" if coin.contract else "ethereum:{address}@"), coin.id
