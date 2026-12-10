import base64
import json
from pathlib import Path

from . import _crypto as c
from .chains import FAMILIES, KEY_VERSIONS

TYPE_NAMES = {"p2wpkh": "Native SegWit", "p2tr": "Taproot", "p2sh-p2wpkh": "Nested SegWit", "p2pkh": "Legacy"}

def taproot_output_key(pub):
    x, y = c.lift(pub)
    if y & 1:
        y = c.P - y
    tweak = int.from_bytes(c.tagged_hash("TapTweak", x.to_bytes(32, "big")), "big")
    output = c.point_add((x, y), c.point_mul(tweak)) if tweak < c.N else None
    if output is None:
        raise ValueError("index gives no valid taproot key, skip it")
    return output[0].to_bytes(32, "big")


def _keccak_address(pub):
    return c.keccak256(c.serialize(c.lift(pub), compressed=False)[1:])[12:]


def evm_address(pub):
    hexaddr = _keccak_address(pub).hex()
    digest = c.keccak256(hexaddr.encode()).hex()
    return "0x" + "".join(ch.upper() if int(digest[i], 16) >= 8 else ch for i, ch in enumerate(hexaddr))


def tron_address(pub):
    return c.b58encode_check(b"\x41" + _keccak_address(pub))


def utxo_address(family, kind, pub):
    spec = FAMILIES[family]
    if kind == "p2wpkh":
        return c.segwit_address(spec["hrp"], 0, c.hash160(pub))
    if kind == "p2tr":
        return c.segwit_address(spec["hrp"], 1, taproot_output_key(pub))
    if kind == "p2sh-p2wpkh":
        return c.b58encode_check(c.version_bytes(spec["p2sh"]) + c.hash160(b"\x00\x14" + c.hash160(pub)))
    if kind == "p2pkh":
        if spec.get("cashaddr"):
            return c.cashaddr(spec["cashaddr"], 0, c.hash160(pub))
        return c.b58encode_check(c.version_bytes(spec["p2pkh"]) + c.hash160(pub))
    raise ValueError(f"unknown address type {kind!r}")


def ckd_pub(key, chain_code, index):
    if not 0 <= index < 2**31:
        raise ValueError("index out of range")
    digest = c.hmac_sha512(chain_code, key + index.to_bytes(4, "big"))
    tweak = int.from_bytes(digest[:32], "big")
    child = c.point_add(c.point_mul(tweak), c.lift(key)) if tweak < c.N else None
    if child is None:
        raise ValueError(f"index {index} gives no valid key, skip it")
    return c.serialize(child), digest[32:]


class AccountKey:
    model = "A"

    def __init__(self, text, family):
        if family not in FAMILIES or FAMILIES[family]["model"] != "A":
            raise ValueError(f"unknown key family {family!r}")
        text = (text or "").strip()
        if len(text.split()) >= 12:
            raise ValueError("this looks like a recovery phrase. Never put it on the server, use the account xpub from the setup tool")
        kind, _, xpub = text.rpartition(":")
        kind = kind.strip().lower()
        try:
            raw = c.b58decode_check(xpub.strip())
        except ValueError as e:
            raise ValueError(f"not an extended public key: {e}") from None
        if len(raw) != 78:
            raise ValueError("not an extended public key (xpub/zpub)")
        key = raw[45:]
        if key[0] == 0:
            raise ValueError("this is a PRIVATE key (xprv/zprv). Never put it on the server, use the matching xpub/zpub instead")
        c.lift(key)
        spec = FAMILIES[family]
        self.family = family
        if spec["kind"] == "utxo":
            kind = kind or KEY_VERSIONS.get(raw[:4].hex(), "p2pkh")
            if kind not in spec["types"]:
                raise ValueError(f"unknown address type {kind!r} for {family}, use one of: {', '.join(spec['types'])}")
            self.kind = kind
            self.label = spec["label"] if len(spec["types"]) == 1 else f"{spec['label']} ({TYPE_NAMES[kind]})"
        else:
            if kind:
                raise ValueError("only BTC and LTC keys take an address type prefix")
            self.kind = spec["kind"]
            self.label = spec["label"]
        self.chain_code = raw[13:45]
        self.key = key
        self.id = c.sha256(raw[13:]).hex()[:12]
        self._receive = None

    def child(self, index):
        if self._receive is None:
            self._receive = ckd_pub(self.key, self.chain_code, 0)
        return ckd_pub(*self._receive, index)[0]

    def address(self, index):
        pub = self.child(index)
        if self.kind == "evm":
            return evm_address(pub)
        if self.kind == "tron":
            return tron_address(pub)
        return utxo_address(self.family, self.kind, pub)


def ton_parse(text):
    text = (text or "").strip()
    if ":" in text:
        workchain, _, account = text.partition(":")
        try:
            account = bytes.fromhex(account)
            workchain = int(workchain)
        except ValueError:
            raise ValueError("this is not a TON address") from None
        if len(account) != 32:
            raise ValueError("a raw TON address has 64 hex characters after the colon")
        return workchain, account, None
    if len(text) != 48:
        raise ValueError("a TON address has 48 characters")
    try:
        raw = base64.urlsafe_b64decode(text.replace("+", "-").replace("/", "_"))
    except ValueError:
        raise ValueError("this is not a TON address") from None
    if len(raw) != 36 or c.crc16(raw[:34]) != int.from_bytes(raw[34:], "big"):
        raise ValueError("bad checksum, the address was not copied correctly")
    if raw[0] & 0x80:
        raise ValueError("this is a testnet address")
    if raw[0] not in (0x11, 0x51):
        raise ValueError("this is not a TON wallet address")
    return (raw[1] - 256 if raw[1] > 127 else raw[1]), raw[2:34], raw[0] == 0x11


def ton_friendly(workchain, account, bounceable=False):
    raw = bytes([0x11 if bounceable else 0x51, workchain & 0xFF]) + account
    return base64.urlsafe_b64encode(raw + c.crc16(raw).to_bytes(2, "big")).decode()


def ton_raw(text):
    workchain, account, _ = ton_parse(text)
    return f"{workchain}:{account.hex()}"


class TonAddress:
    model = "B"
    family = "ton"
    kind = "ton"
    label = "TON"

    def __init__(self, text):
        workchain, account, _ = ton_parse(text)
        if workchain != 0:
            raise ValueError("use your normal wallet address (workchain 0)")
        self.raw = f"0:{account.hex()}"
        self.friendly = ton_friendly(0, account)
        self.id = c.sha256(self.raw.encode()).hex()[:12]

    def address(self, index=0):
        return self.friendly


SOLANA_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
SOLANA_ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"


def solana_token_account(owner, mint):
    seeds = c.b58decode(owner) + c.b58decode(SOLANA_TOKEN_PROGRAM) + c.b58decode(mint)
    program = c.b58decode(SOLANA_ATA_PROGRAM)
    for bump in range(255, -1, -1):
        digest = c.sha256(seeds + bytes([bump]) + program + b"ProgramDerivedAddress")
        if not c.ed25519_on_curve(digest):
            return c.b58encode(digest)
    raise ValueError("no token account address for this owner and mint")


class SolanaAddress:
    model = "B"
    family = "solana"
    kind = "solana"
    label = "Solana"

    def __init__(self, text):
        text = (text or "").strip()
        if len(text.split()) >= 12:
            raise ValueError("this looks like a recovery phrase. Never put it on the server, use your wallet's address")
        try:
            raw = c.b58decode(text)
        except ValueError:
            raise ValueError("not a Solana address") from None
        if len(raw) == 64:
            raise ValueError("this is a PRIVATE key. Never put it on the server, use the address from your wallet's Receive screen")
        if len(raw) != 32:
            raise ValueError("not a Solana address (it must be 32 bytes)")
        if not c.ed25519_on_curve(raw):
            raise ValueError("this is not a wallet address (maybe a token account). Use the address from your wallet's Receive screen")
        self.text = c.b58encode(raw)
        self.id = c.sha256(raw).hex()[:12]

    def address(self, index=0):
        return self.text


def load_vectors():
    return json.loads((Path(__file__).parent / "data" / "vectors.json").read_text("utf-8"))


_SELFTEST_PASSED = []


def ensure_selftest():
    if not _SELFTEST_PASSED:
        selftest()
        _SELFTEST_PASSED.append(True)


def selftest(vectors=None):
    v = vectors or load_vectors()
    for item in v["hashes"]:
        data = bytes.fromhex(item["hex"])
        got = {"keccak256": c.keccak256, "ripemd160": c.ripemd160_py, "hash160": c.hash160}[item["fn"]](data).hex()
        if got != item["out"]:
            raise AssertionError(f"{item['fn']} self-test failed")
    for item in v["keys"]:
        account = AccountKey(item["key"], item["family"])
        if account.kind != item["kind"] or account.id != item["account_id"]:
            raise AssertionError(f"{item['family']} {item['kind']} key self-test failed")
        for index, address in item["addresses"].items():
            if account.address(int(index)) != address:
                raise AssertionError(f"{item['family']} {item['kind']} address self-test failed at index {index}")
    for item in v["ton"]["forms"]:
        workchain, account, bounceable = ton_parse(item["friendly"])
        if f"{workchain}:{account.hex()}" != item["raw"] or ton_friendly(workchain, account, bounceable) != item["friendly"]:
            raise AssertionError(f"TON address self-test failed for {item['friendly']}")
