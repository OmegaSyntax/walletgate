import logging
import threading
import time
import urllib.parse

from .amounts import normalize, parse
from .errors import PriceError
from .readers import http_json

log = logging.getLogger("walletgate")

CACHE_SECONDS = 60


def _coinbase(fetch, ticker):
    return fetch(f"https://api.coinbase.com/v2/prices/{urllib.parse.quote(ticker)}-USD/spot")["data"]["amount"]


def _coingecko(fetch, ticker):
    query = urllib.parse.urlencode({"ids": ticker, "vs_currencies": "usd"})
    return fetch(f"https://api.coingecko.com/api/v3/simple/price?{query}")[ticker]["usd"]


def _binance(fetch, ticker):
    return fetch(f"https://api.binance.com/api/v3/ticker/price?symbol={urllib.parse.quote(ticker)}")["price"]


SOURCES = (("coinbase", _coinbase), ("coingecko", _coingecko), ("binance", _binance))


class Rates:
    def __init__(self, fetch_json=http_json, clock=time.time):
        self.fetch = fetch_json
        self.clock = clock
        self._cache = {}
        self._lock = threading.Lock()

    def usd(self, coin):
        key = coin.id if not coin.price else tuple(sorted(coin.price.items()))
        with self._lock:
            hit = self._cache.get(key)
        if hit and self.clock() - hit[1] < CACHE_SECONDS:
            return hit[0]
        for name, source in SOURCES:
            ticker = coin.price.get(name)
            if not ticker:
                continue
            try:
                price = normalize(str(source(self.fetch, ticker)))
            except Exception as e:
                log.warning("walletgate: %s price for %s failed: %r", name, coin.symbol, e)
                continue
            if parse(price)[0] > 0:
                with self._lock:
                    self._cache[key] = (price, self.clock())
                return price
        raise PriceError(f"no price feed answered for {coin.symbol}")
