import json
from dataclasses import dataclass, field
from pathlib import Path

DATA = json.loads((Path(__file__).parent / "data" / "chains.json").read_text("utf-8"))
FAMILIES = DATA["families"]
KEY_VERSIONS = DATA["key_versions"]
DEFAULT_ORDER = tuple(DATA["default_order"])


@dataclass(frozen=True)
class Chain:
    id: str
    name: str
    short: str
    family: str
    reader: str
    tier: int
    endpoints: tuple
    confirmations: int
    explorer: str
    eta: str
    uri: str = "{address}"
    link: str = ""
    chain_id: int = 0
    gas: str = ""
    l1_fee: str = ""
    confirm_tag: str = ""
    api_key: str = ""
    keyed_endpoint: str = ""

    @property
    def model(self):
        return FAMILIES[self.family]["model"]

    @property
    def memo_kind(self):
        return FAMILIES[self.family].get("memo_kind", "")


@dataclass(frozen=True)
class Coin:
    id: str
    symbol: str
    chain: str
    decimals: int
    places: int
    contract: str = ""
    stable: bool = False
    price: dict = field(default_factory=dict, hash=False, compare=False)
    name: str = ""
    uri: str = ""
    link: str = ""


def _chain(raw):
    raw = dict(raw)
    raw["endpoints"] = tuple(raw["endpoints"])
    return Chain(**{k: v for k, v in raw.items() if v is not None})


CHAINS = {c["id"]: _chain(c) for c in DATA["chains"]}
COINS = {c["id"]: Coin(**c) for c in DATA["coins"]}
