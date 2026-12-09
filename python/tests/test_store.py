import os
import threading

import pytest

from walletgate import open_store
from walletgate.store import TagTaken

URLS = ["memory:", "sqlite"] + [os.environ[k] for k in ("WALLETGATE_TEST_POSTGRES", "WALLETGATE_TEST_MYSQL", "WALLETGATE_TEST_MONGO") if os.environ.get(k)]


@pytest.fixture(params=URLS)
def store(request, tmp_path):
    url = request.param
    if url == "sqlite":
        url = f"sqlite:///{tmp_path / 'store.db'}"
    store = open_store(url)
    prefix = f"t{os.getpid()}_{abs(hash(request.node.name)) % 10**8}_"
    if not url.startswith(("memory", "sqlite")):
        store = type(store)(store._connect, store._dialect, prefix) if hasattr(store, "_dialect") else _mongo(url, prefix)
    return store


def _mongo(url, prefix):
    from pymongo import MongoClient

    from walletgate.store import MongoStore

    return MongoStore(MongoClient(url)["walletgate_test"], prefix)


def order(i, **fields):
    base = {
        "id": f"{i:024x}", "customer_id": "c", "ref": "r", "usd": "4", "coin": "ton", "network": "ton", "family": "ton",
        "account": "acc", "index": 0, "address": "UQ", "memo": f"{10000000 + i}", "reference": None, "amount": "4.00",
        "units": "4" + "0" * 30, "rate": None, "status": "waiting", "received": "0", "txids": [], "late": False,
        "review_reason": None, "created_at": 100 + i, "updated_at": 100 + i, "expires_at": 1000, "seen_at": None,
        "paid_at": None, "checked_at": None,
    }
    base.update(fields)
    return base


def test_round_trip_and_big_amounts(store):
    store.insert(order(1, txids=["a", "b"]))
    got = store.get(f"{1:024x}")
    assert got["units"] == "4" + "0" * 30 and got["txids"] == ["a", "b"] and got["late"] is False and got["index"] == 0
    assert store.get(f"{2:024x}") is None


def test_unique_tags(store):
    store.insert(order(1))
    with pytest.raises(TagTaken):
        store.insert(order(2, memo=f"{10000001}"))
    store.insert(order(3, memo=f"{10000001}", network="other"))
    store.insert(order(4, memo=None, network="bsc"))
    store.insert(order(5, memo=None, network="bsc"))


def test_move_is_conditional(store):
    store.insert(order(1))
    assert store.move(f"{1:024x}", ["confirming"], "paid") is None
    moved = store.move(f"{1:024x}", ["waiting", "confirming"], "paid", {"paid_at": 5, "late": True})
    assert moved["status"] == "paid" and moved["paid_at"] == 5 and moved["late"] is True
    assert store.move(f"{1:024x}", ["waiting", "confirming"], "paid") is None


def test_queries(store):
    store.insert(order(1))
    store.insert(order(2, status="expired", expires_at=500))
    store.insert(order(3, status="cancelled", expires_at=50))
    store.insert(order(4, status="done", customer_id="d"))
    assert {o["id"][-1] for o in store.due()} == {"1"}
    assert {o["id"][-1] for o in store.due(late_since=100)} == {"1", "2"}
    assert store.open_order("c")["id"] == f"{1:024x}"
    assert store.open_order("nobody") is None
    assert store.count_since("c", 101) == 2
    assert [o["id"][-1] for o in store.find(["done", "expired"])] == ["4", "2"]
    assert [o["id"][-1] for o in store.find(None, network="ton", limit=2)] == ["4", "3"]
    store.update(f"{1:024x}", {"received": "7", "txids": ["x"]})
    assert store.get(f"{1:024x}")["received"] == "7"


def test_next_index_is_atomic(store):
    results = []
    lock = threading.Lock()

    def work():
        for _ in range(25):
            value = store.next_index("evm", "acc")
            with lock:
                results.append(value)

    threads = [threading.Thread(target=work) for _ in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(results) == list(range(1, 101))
    assert store.next_index("evm", "other") == 1
