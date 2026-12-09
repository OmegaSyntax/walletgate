import dataclasses
import os
import time
import urllib.error

import pytest

from walletgate import CHAINS, COINS, Readers
from walletgate.rates import SOURCES
from walletgate.readers import http_json

pytestmark = pytest.mark.skipif(not os.environ.get("WALLETGATE_LIVE"), reason="set WALLETGATE_LIVE=1 to read the real chains")

PROBES = {
    "evm": "0x9858EfFD232B4033E47d90003D41EC34EcaEda94",
    "tron": "TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH",
    "btc": "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu",
    "ltc": "ltc1qjmxnz78nmc8nq77wuxh25n2es7rzm5c2rkk4wh",
    "ton": "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY",
}
CASES = [
    (chain.id, endpoint, coin.id)
    for chain in CHAINS.values() for endpoint in chain.endpoints
    for coin in COINS.values() if coin.chain == chain.id
]


@pytest.mark.parametrize("chain_id,endpoint,coin_id", CASES, ids=lambda x: str(x).split("//")[-1])
def test_every_endpoint_reads_every_coin(chain_id, endpoint, coin_id):
    chain = dataclasses.replace(CHAINS[chain_id], endpoints=(endpoint,))
    readers = Readers({"trongrid": os.environ.get("WALLETGATE_TRONGRID_API_KEY"), "toncenter": os.environ.get("WALLETGATE_TONCENTER_API_KEY")})
    seen = readers.read(chain, COINS[coin_id], PROBES[chain.family], "12345678", 0)
    assert seen.total >= seen.confirmed >= 0


@pytest.mark.parametrize("chain_id", [c.id for c in CHAINS.values() if c.reader == "evm"])
def test_evm_endpoints_report_the_right_chain(chain_id):
    chain = CHAINS[chain_id]
    for endpoint in chain.endpoints:
        reply = http_json(endpoint, {"jsonrpc": "2.0", "id": 1, "method": "eth_chainId", "params": []})
        assert int(reply["result"], 16) == chain.chain_id, endpoint


_PRICES = {}


def _price(name, source, ticker):
    if (name, ticker) not in _PRICES:
        time.sleep(2 if name == "coingecko" else 0.2)
        try:
            _PRICES[(name, ticker)] = float(source(http_json, ticker))
        except urllib.error.HTTPError as e:
            if e.code != 429:
                raise
            _PRICES[(name, ticker)] = None
    return _PRICES[(name, ticker)]


@pytest.mark.parametrize("coin_id", [c.id for c in COINS.values() if c.price])
def test_every_price_source(coin_id):
    coin = COINS[coin_id]
    prices = [_price(name, source, coin.price[name]) for name, source in SOURCES if coin.price.get(name)]
    prices = [p for p in prices if p is not None]
    if not prices:
        pytest.skip("every source is rate-limiting this machine")
    assert all(p > 0 for p in prices)
    assert max(prices) / min(prices) < 1.1, prices
