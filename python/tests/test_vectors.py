import hashlib
import random
from pathlib import Path

import pytest

from conftest import VECTORS
from walletgate import _crypto as c
from walletgate import amounts, keys
from walletgate.readers import memo_matches

ROOT = Path(__file__).resolve().parent.parent.parent
ERRORS = {"private": "PRIVATE", "checksum": "checksum", "prefix": "prefix", "type": "address type", "phrase": "recovery phrase",
          "testnet": "testnet", "length": "characters", "workchain": "workchain"}


def test_packaged_data_matches_spec():
    spec = ROOT / "spec"
    if not spec.exists():
        pytest.skip("not in the repository")
    data = Path(__file__).resolve().parent.parent / "walletgate" / "data"
    for name in ("chains.json", "vectors.json"):
        assert (data / name).read_bytes() == (spec / name).read_bytes(), f"run python spec/sync.py ({name})"


@pytest.mark.parametrize("item", VECTORS["hashes"], ids=lambda i: f"{i['fn']}-{len(i['hex'])}")
def test_hashes(item):
    data = bytes.fromhex(item["hex"])
    if item["fn"] == "keccak256":
        assert c.keccak256(data).hex() == item["out"]
    elif item["fn"] == "ripemd160":
        assert c.ripemd160_py(data).hex() == item["out"]
        assert c.ripemd160(data).hex() == item["out"]
    else:
        assert c.hash160(data).hex() == item["out"]


@pytest.mark.parametrize("item", VECTORS["keys"], ids=lambda i: f"{i['family']}-{i['kind']}")
def test_addresses(item):
    account = keys.AccountKey(item["key"], item["family"])
    assert account.kind == item["kind"]
    assert account.id == item["account_id"]
    for index, address in item["addresses"].items():
        assert account.address(int(index)) == address


@pytest.mark.parametrize("item", VECTORS["bad_keys"], ids=lambda i: i["error"])
def test_bad_keys(item):
    with pytest.raises(ValueError) as e:
        keys.AccountKey(item["key"], item["family"])
    assert ERRORS[item["error"]] in str(e.value)


def test_same_account_id_for_every_prefix():
    for item in VECTORS["same_account_id"]:
        ids = {keys.AccountKey(k, item["family"]).id for k in item["keys"]}
        assert len(ids) == 1


def test_ton_forms():
    for item in VECTORS["ton"]["forms"]:
        assert keys.ton_raw(item["friendly"]) == item["raw"]
    for item in VECTORS["ton"]["accounts"]:
        assert keys.TonAddress(item["input"]).friendly == item["show"]
    for item in VECTORS["ton"]["bad"]:
        with pytest.raises(ValueError) as e:
            keys.TonAddress(item["input"])
        assert ERRORS[item["error"]] in str(e.value)


def test_selftest_passes():
    keys.selftest()


@pytest.mark.parametrize("item", VECTORS["amounts"], ids=lambda i: f"{i['usd']}@{i['rate']}")
def test_amounts(item):
    assert amounts.order_amount(item["usd"], item["rate"], item["places"], item["decimals"]) == (item["amount"], item["units"])


@pytest.mark.parametrize("item", VECTORS["enough"], ids=lambda i: f"{i['units']}-{i['tolerance']}")
def test_enough(item):
    assert str(amounts.enough(item["units"], amounts.tolerance_bp(item["tolerance"]))) == item["enough"]


def test_remaining_and_display():
    for item in VECTORS["remaining"]:
        assert amounts.remaining(item["units"], item["received"], item["decimals"], item["places"]) == item["remaining"]
    for item in VECTORS["display"]:
        assert amounts.display(item["units"], item["decimals"]) == item["amount"]


def test_memo_match():
    for item in VECTORS["memo_match"]:
        assert memo_matches(item["comment"], item["memo"]) is item["match"], item


def test_ripemd_fallback_matches_hashlib_when_present():
    try:
        hashlib.new("ripemd160", b"")
    except ValueError:
        pytest.skip("hashlib has no ripemd160 here")
    for n in (0, 1, 55, 56, 63, 64, 65, 119, 120, 500):
        data = bytes(random.getrandbits(8) for _ in range(n))
        assert c.ripemd160_py(data) == hashlib.new("ripemd160", data).digest()


def test_derivation_matches_bip_utils_for_random_seeds():
    bip = pytest.importorskip("bip_utils")
    formats = [
        (bip.Bip44, bip.Bip44Coins.BITCOIN, "btc", "p2pkh"), (bip.Bip49, bip.Bip49Coins.BITCOIN, "btc", "p2sh-p2wpkh"),
        (bip.Bip84, bip.Bip84Coins.BITCOIN, "btc", "p2wpkh"), (bip.Bip86, bip.Bip86Coins.BITCOIN, "btc", "p2tr"),
        (bip.Bip44, bip.Bip44Coins.LITECOIN, "ltc", "p2pkh"), (bip.Bip49, bip.Bip49Coins.LITECOIN, "ltc", "p2sh-p2wpkh"),
        (bip.Bip84, bip.Bip84Coins.LITECOIN, "ltc", "p2wpkh"),
        (bip.Bip44, bip.Bip44Coins.ETHEREUM, "evm", "evm"), (bip.Bip44, bip.Bip44Coins.TRON, "tron", "tron"),
    ]
    rng = random.Random(1)
    for _ in range(3):
        seed = bytes(rng.getrandbits(8) for _ in range(64))
        for cls, coin, family, kind in formats:
            account = cls.FromSeed(seed, coin).Purpose().Coin().Account(0)
            xpub = account.PublicKey().ToExtended()
            mine = keys.AccountKey(f"{kind}:{xpub}" if family in ("btc", "ltc") else xpub, family)
            chain = account.Change(bip.Bip44Changes.CHAIN_EXT)
            for index in (0, rng.randrange(1, 2**31)):
                assert mine.address(index) == chain.AddressIndex(index).PublicKey().ToAddress(), (family, kind, index)
