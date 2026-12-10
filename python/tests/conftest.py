import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from walletgate import Gateway, Seen

VECTORS = json.loads((Path(__file__).resolve().parent.parent / "walletgate" / "data" / "vectors.json").read_text("utf-8"))
KEYS = {(k["family"], k["kind"]): k for k in VECTORS["keys"]}
EVM_KEY = KEYS[("evm", "evm")]["key"]
TRON_KEY = KEYS[("tron", "tron")]["key"]
BTC_KEY = KEYS[("btc", "p2wpkh")]["key"]
TON_ADDRESS = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY"


class FakeReader:
    def __init__(self):
        self.seen = Seen()
        self.funded = set()
        self.fail = False
        self.calls = []
        self.references = []

    def read(self, chain, coin, address, memo=None, since=0, reference=None):
        self.calls.append((chain.id, coin.id, address, memo))
        self.references.append(reference)
        if self.fail:
            raise RuntimeError("endpoint down")
        if address in self.funded:
            return Seen(5, 5)
        return Seen(self.seen.total, self.seen.confirmed, self.seen.txids)


class FakeRates:
    def __init__(self, price="2"):
        self.price = price

    def usd(self, coin):
        return self.price


class Clock:
    def __init__(self, now=1_000_000):
        self.now = now

    def __call__(self):
        return self.now


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def reader():
    return FakeReader()


@pytest.fixture
def make_gateway(clock, reader):
    def make(**kwargs):
        config = {
            "keys": {"evm": EVM_KEY, "tron": TRON_KEY, "btc": BTC_KEY},
            "addresses": {"ton": TON_ADDRESS},
            "store": "memory:",
            "readers": reader,
            "rates": FakeRates(),
            "clock": clock,
        }
        config.update(kwargs)
        return Gateway(**config)

    return make
