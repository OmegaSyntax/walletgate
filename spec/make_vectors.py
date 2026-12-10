import base64
import binascii
import json
import sys
from pathlib import Path

from bip_utils import (Bip32Slip10Secp256k1, Bip39SeedGenerator, Bip44, Bip44Changes, Bip44Coins, Bip49, Bip49Coins,
                       Bip84, Bip84Coins, Bip86, Bip86Coins, P2TRAddrEncoder)
from Crypto.Hash import RIPEMD160, keccak

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "python"))

from walletgate import _crypto as c
from walletgate import keys

MNEMONIC = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
SEED = Bip39SeedGenerator(MNEMONIC).Generate()
INDEXES = [0, 1, 7, 100, 2147483647]

REFERENCE = {
    ("btc", "p2wpkh"): {0: "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu", 7: "bc1qhxgzmkmwvrlwvlfn4qe57lx2qdfg8phycnsarn"},
    ("btc", "p2tr"): {0: "bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr"},
    ("btc", "p2sh-p2wpkh"): {0: "37VucYSaXLCAsxYyAPfbSi9eh4iEcbShgf"},
    ("btc", "p2pkh"): {0: "1LqBGSKuX5yYUonjxT5qGfpUsXKYYWeabA"},
    ("ltc", "p2wpkh"): {0: "ltc1qjmxnz78nmc8nq77wuxh25n2es7rzm5c2rkk4wh"},
    ("ltc", "p2sh-p2wpkh"): {0: "M7wtsL7wSHDBJVMWWhtQfTMSYYkyooAAXM"},
    ("ltc", "p2pkh"): {0: "LUWPbpM43E2p7ZSh8cyTBEkvpHmr3cB8Ez"},
    ("ltc", "p2tr"): {0: "ltc1puht8rk95c53q3u9w3pf9h3jfcutcrl9lxc7rqsdthjrse4k6sn7q9tuqm9"},
    ("evm", "evm"): {0: "0x9858EfFD232B4033E47d90003D41EC34EcaEda94", 7: "0x593814d3309e2dF31D112824F0bb5aa7Cb0D7d47"},
    ("tron", "tron"): {0: "TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH", 7: "TFj86XAQYBPvwUknt9yxmbc4k3zwUC7iVW"},
    ("doge", "p2pkh"): {0: "DBus3bamQjgJULBJtYXpEzDWQRwF5iwxgC", 1: "DAcDAtJRztxBHyA6D6h8du1HguyTR43Mas"},
    ("bch", "p2pkh"): {0: "qqyx49mu0kkn9ftfj6hje6g2wfer34yfnq5tahq3q6", 1: "qp8sfdhgjlq68hlzka9lcsxtcnvuvnd0xqxugfzzc5"},
    ("zec", "p2pkh"): {0: "t1XVXWCvpMgBvUaed4XDqWtgQgJSu1Ghz7F", 1: "t1aQ2b1XszNVo15BguYLbQGqETBL9QZA8Jq"},
}
SOLANA_TEST_ADDRESS = "HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk"
REFERENCE_KEYS = {
    ("btc", "p2wpkh"): "zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs",
    ("btc", "p2tr"): "p2tr:xpub6BgBgsespWvERF3LHQu6CnqdvfEvtMcQjYrcRzx53QJjSxarj2afYWcLteoGVky7D3UKDP9QyrLprQ3VCECoY49yfdDEHGCtMMj92pReUsQ",
    ("btc", "p2sh-p2wpkh"): "ypub6Ww3ibxVfGzLrAH1PNcjyAWenMTbbAosGNB6VvmSEgytSER9azLDWCxoJwW7Ke7icmizBMXrzBx9979FfaHxHcrArf3zbeJJJUZPf663zsP",
    ("btc", "p2pkh"): "xpub6BosfCnifzxcFwrSzQiqu2DBVTshkCXacvNsWGYJVVhhawA7d4R5WSWGFNbi8Aw6ZRc1brxMyWMzG3DSSSSoekkudhUd9yLb6qx39T9nMdj",
    ("ltc", "p2wpkh"): "zpub6rPo5mF47z5coVm5rvWv7fv181awb7Vckn5Cf3xQXBVKu18kuBHDhNi1Jrb4br6vVD3ZbrnXemEsWJoR18mZwkUdzwD8TQnHDUCGxqZ6swA",
    ("ltc", "p2sh-p2wpkh"): "ypub6WZ2nNciqS7sCCFCH64AswfvBu4pLXTdDQcvTkrSFyEbashNb6vEJwXTCB7axKdR4TSbNYTqnU7S6sYPs9afBYqTytiTdjzmcDVRuYcrtso",
    ("ltc", "p2pkh"): "xpub6BnJJjq783EdyBeQPA9P9ao9DTS3fUqyKG5NJDcrCiwwxEkesGoHN94LZRGE7rz1jgcvmmp8j55BNx573KFq1WBwKiemzkdfNKffKx6Mvku",
    ("evm", "evm"): "xpub6DCoCpSuQZB2jawqnGMEPS63ePKWkwWPH4TU45Q7LPXWuNd8TMtVxRrgjtEshuqpK3mdhaWHPFsBngh5GFZaM6si3yZdUsT8ddYM3PwnATt",
    ("tron", "tron"): "xpub6D1AabNHCupeiLM65ZR9UStMhJ1vCpyV4XbZdyhMZBiJXALQtmn9p42VTQckoHVn8WNqS7dqnJokZHAHcHGoaQgmv8D45oNUKx6DZMNZBCd",
}
BIP = {
    ("btc", "p2pkh"): (Bip44, Bip44Coins.BITCOIN), ("btc", "p2sh-p2wpkh"): (Bip49, Bip49Coins.BITCOIN),
    ("btc", "p2wpkh"): (Bip84, Bip84Coins.BITCOIN), ("btc", "p2tr"): (Bip86, Bip86Coins.BITCOIN),
    ("ltc", "p2pkh"): (Bip44, Bip44Coins.LITECOIN), ("ltc", "p2sh-p2wpkh"): (Bip49, Bip49Coins.LITECOIN),
    ("ltc", "p2wpkh"): (Bip84, Bip84Coins.LITECOIN),
    ("evm", "evm"): (Bip44, Bip44Coins.ETHEREUM), ("tron", "tron"): (Bip44, Bip44Coins.TRON),
    ("doge", "p2pkh"): (Bip44, Bip44Coins.DOGECOIN), ("bch", "p2pkh"): (Bip44, Bip44Coins.BITCOIN_CASH),
    ("zec", "p2pkh"): (Bip44, Bip44Coins.ZCASH),
}
LTC_TAPROOT = Bip32Slip10Secp256k1.FromSeed(SEED).DerivePath("m/86'/2'/0'")
REFERENCE_KEYS[("ltc", "p2tr")] = "p2tr:" + LTC_TAPROOT.PublicKey().ToExtended()
for _family, _coin in (("doge", Bip44Coins.DOGECOIN), ("bch", Bip44Coins.BITCOIN_CASH), ("zec", Bip44Coins.ZCASH)):
    REFERENCE_KEYS[(_family, "p2pkh")] = Bip44.FromSeed(SEED, _coin).Purpose().Coin().Account(0).PublicKey().ToExtended()


def bip_addresses(family, kind):
    if (family, kind) == ("ltc", "p2tr"):
        chain = LTC_TAPROOT.ChildKey(0)
        return LTC_TAPROOT, {i: P2TRAddrEncoder.EncodeKey(chain.ChildKey(i).PublicKey().KeyObject(), hrp="ltc") for i in INDEXES}
    cls, coin = BIP[(family, kind)]
    account = cls.FromSeed(SEED, coin).Purpose().Coin().Account(0)
    chain = account.Change(Bip44Changes.CHAIN_EXT)
    return account, {i: chain.AddressIndex(i).PublicKey().ToAddress().removeprefix("bitcoincash:") for i in INDEXES}


def key_vectors():
    out = []
    for (family, kind), text in REFERENCE_KEYS.items():
        account, expected = bip_addresses(family, kind)
        mine = keys.AccountKey(text, family)
        assert mine.kind == kind, (family, kind, mine.kind)
        got = {i: mine.address(i) for i in INDEXES}
        assert got == expected, (family, kind, got, expected)
        for i, address in REFERENCE[(family, kind)].items():
            assert got[i] == address, (family, kind, i)
        out.append({"family": family, "kind": kind, "key": text, "account_id": mine.id,
                    "addresses": {str(i): a for i, a in got.items()}})
    return out


def bad_keys():
    zprv = Bip84.FromSeed(SEED, Bip84Coins.BITCOIN).Purpose().Coin().Account(0).PrivateKey().ToExtended()
    good = REFERENCE_KEYS[("evm", "evm")]
    broken = good[:-1] + ("A" if good[-1] != "A" else "B")
    return [
        {"family": "btc", "key": zprv, "error": "private"},
        {"family": "evm", "key": broken, "error": "checksum"},
        {"family": "evm", "key": "xpub661MyMwAqRbcF", "error": "checksum"},
        {"family": "evm", "key": "p2tr:" + good, "error": "prefix"},
        {"family": "btc", "key": "p2xx:" + good, "error": "type"},
        {"family": "doge", "key": "p2tr:" + REFERENCE_KEYS[("doge", "p2pkh")], "error": "type"},
        {"family": "evm", "key": MNEMONIC, "error": "phrase"},
        {"family": "doge", "key": REFERENCE_KEYS[("btc", "p2wpkh")], "error": "type"},
    ]


def same_account_ids():
    raw = c.b58decode_check(REFERENCE_KEYS[("btc", "p2wpkh")])
    as_xpub = c.b58encode_check(bytes.fromhex("0488b21e") + raw[4:])
    return [{"family": "btc", "keys": ["p2wpkh:" + as_xpub, REFERENCE_KEYS[("btc", "p2wpkh")]]}]


def hash_vectors():
    out = []
    for data in [b"", b"abc", b"a" * 200, bytes(range(256))]:
        out.append({"fn": "keccak256", "hex": data.hex(), "out": keccak.new(digest_bits=256, data=data).hexdigest()})
        out.append({"fn": "ripemd160", "hex": data.hex(), "out": RIPEMD160.new(data).hexdigest()})
    pub = bytes.fromhex("0330d54fd0dd420a6e5f8d3624f5f3482cae350f79d5f0753bf5beef9c2d91af3c")
    out.append({"fn": "hash160", "hex": pub.hex(), "out": RIPEMD160.new(c.sha256(pub)).hexdigest()})
    assert keccak.new(digest_bits=256, data=b"").hexdigest() == "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470"
    assert RIPEMD160.new(b"abc").hexdigest() == "8eb208f7e05d987a9b044a8e98c6b087f15a0bfc"
    return out


def ton_vectors():
    forms = [
        {"friendly": "EQAPFyIwffTZLTX-3G6NWyiPMCPclwOtdus0vgD_xs32eUKe", "raw": "0:0f1722307df4d92d35fedc6e8d5b288f3023dc9703ad76eb34be00ffc6cdf679"},
        {"friendly": "UQCD39VS5jcptHL8vMjEXrzGaRcCVYto7HUn4bpAOg8xqEBI", "raw": "0:83dfd552e63729b472fcbcc8c45ebcc6691702558b68ec7527e1ba403a0f31a8"},
        {"friendly": "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs", "raw": "0:b113a994b5024a16719f69139328eb759596c38a25f59028b146fecdc3621dfe"},
    ]
    good = forms[0]["friendly"]
    raw = bytearray(base64.urlsafe_b64decode(good))
    raw[0] |= 0x80
    raw[34:] = c.crc16(bytes(raw[:34])).to_bytes(2, "big")
    testnet = base64.urlsafe_b64encode(bytes(raw)).decode()
    bad_crc = good[:-1] + ("A" if good[-1] != "A" else "B")
    masterchain = keys.ton_friendly(-1, bytes(32))
    body = b"\x51\x00" + bytes.fromhex(forms[0]["raw"][2:])
    show = base64.urlsafe_b64encode(body + binascii.crc_hqx(body, 0).to_bytes(2, "big")).decode()
    accounts = [
        {"input": good, "show": show},
        {"input": forms[0]["raw"], "show": show},
        {"input": "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY", "show": "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY"},
    ]
    for item in accounts:
        assert keys.TonAddress(item["input"]).friendly == item["show"], item
    return {
        "forms": forms,
        "accounts": accounts,
        "bad": [
            {"input": testnet, "error": "testnet"},
            {"input": bad_crc, "error": "checksum"},
            {"input": good[:-1], "error": "length"},
            {"input": masterchain, "error": "workchain"},
            {"input": "0:abcd", "error": "length"},
        ],
    }


def program_address(seeds, program):
    for bump in range(255, -1, -1):
        digest = c.sha256(b"".join(seeds) + bytes([bump]) + program + b"ProgramDerivedAddress")
        if not c.ed25519_on_curve(digest):
            return digest
    raise AssertionError("no program address")


def solana_vectors():
    from bip_utils import Bip44Changes as Changes
    derived = Bip44.FromSeed(SEED, Bip44Coins.SOLANA).Purpose().Coin().Account(0).Change(Changes.CHAIN_EXT).PublicKey().ToAddress()
    assert derived == SOLANA_TEST_ADDRESS, derived
    owner = c.b58decode(SOLANA_TEST_ADDRESS)
    token_program = c.b58decode("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA")
    usdc = c.b58decode("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v")
    ata = c.b58encode(program_address([owner, token_program, usdc], c.b58decode("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL")))
    secret = c.b58encode(bytes(range(1, 65)))
    good = [SOLANA_TEST_ADDRESS, "11111111111111111111111111111111", "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM"]
    for text in good:
        assert keys.SolanaAddress(text).address() == text, text
    bad = [
        {"input": ata, "error": "offcurve"},
        {"input": secret, "error": "private"},
        {"input": SOLANA_TEST_ADDRESS[:-3], "error": "length"},
        {"input": SOLANA_TEST_ADDRESS[:-1] + "0", "error": "character"},
        {"input": MNEMONIC, "error": "phrase"},
    ]
    for item in bad:
        try:
            keys.SolanaAddress(item["input"])
        except ValueError:
            continue
        raise AssertionError(f"accepted {item}")
    return {"good": good, "bad": bad, "usdc_token_account": ata}


def main():
    vectors = {
        "seed": MNEMONIC,
        "note": "public BIP39 test phrase, never use it for real money",
        "hashes": hash_vectors(),
        "keys": key_vectors(),
        "bad_keys": bad_keys(),
        "same_account_id": same_account_ids(),
        "ton": ton_vectors(),
        "solana": solana_vectors(),
    }
    vectors.update(json.loads((ROOT / "spec" / "vectors.base.json").read_text("utf-8")))
    (ROOT / "spec" / "vectors.json").write_text(json.dumps(vectors, indent=1, ensure_ascii=False) + "\n", "utf-8")
    print("wrote spec/vectors.json")


if __name__ == "__main__":
    main()
