import argparse
import getpass
import json
import os
import re
import sys
import time
from decimal import Decimal
from pathlib import Path

try:
    import walletgate
except ImportError:
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent / "python"))
    import walletgate

import requests
from bip_utils import (Bip32Slip10Ed25519, Bip32Slip10Secp256k1, Bip39MnemonicValidator, Bip39SeedGenerator, Bip44,
                       Bip44Changes, Bip44Coins, Bip49, Bip49Coins, Bip84, Bip84Coins, Bip86, Bip86Coins, P2TRAddrEncoder,
                       TonAddrEncoder, TonAddrVersions, WifEncoder)

from walletgate import CHAINS, COINS
from walletgate import _crypto as c
from walletgate import keys as hd
from walletgate.chains import FAMILIES

USAGE = """Owner tool for walletgate. Run it on YOUR OWN computer, never on the server: it asks for your recovery phrase.

  walletgate-tools setup [--ask]
      Turns your 12/24 words into the PUBLIC keys and addresses the server needs and prints a ready .env block.
      It checks the blockchains to find which address types your wallet uses; --ask lets you choose instead.

  walletgate-tools sweep <chain> [--to ADDRESS] [--go] [--store URL | --from export.json | --indexes N ... | --scan [GAP]]
      Moves money from paid order addresses into your main address (index 0). Dry run unless --go.
      --scan needs no database: it checks the addresses one by one on the blockchain.

  walletgate-tools keys btc|ltc|doge|bch|zec|evm|tron INDEX [INDEX ...] [--type p2wpkh]
      Prints the private keys of single order addresses (Electrum import format for BTC/LTC, WIF for DOGE/BCH/ZEC).

Every command asks for your recovery phrase. To skip typing it, save it in a text file and add
--seed-file words.txt (or set WALLETGATE_SEED_FILE). A line "passphrase: ..." in that file sets the passphrase.
Delete the file when you're done: anyone who reads it owns your wallet.

After you type the phrase it offers to save it in a password-protected zip (AES-256, ~/.walletgate/seed.zip or
WALLETGATE_VAULT). Next time it asks only for that password; press Enter there to type the phrase instead.
"""

BIP = {"p2pkh": (Bip44, Bip44Coins), "p2sh-p2wpkh": (Bip49, Bip49Coins), "p2wpkh": (Bip84, Bip84Coins), "p2tr": (Bip86, Bip86Coins)}
ELECTRUM_PREFIX = {"p2pkh": "p2pkh:", "p2sh-p2wpkh": "p2wpkh-p2sh:", "p2wpkh": "p2wpkh:", "p2tr": ""}
COIN_TYPES = {"btc": (0,), "ltc": (2, 0)}
BIP44_COINS = {"doge": Bip44Coins.DOGECOIN, "bch": Bip44Coins.BITCOIN_CASH, "zec": Bip44Coins.ZCASH}
LTC_TAPROOT_PATH = "m/86'/2'/0'"
LTC_WIF = b"\xb0"
SEARCH_INDEXES = 30
DETECT_INDEXES = 5
ACTIVE = ("waiting", "confirming")
TON_OPTIONS = [
    ("m/44'/607'/0'", TonAddrVersions.V5R1, "W5"),
    ("m/44'/607'/0'", TonAddrVersions.V4, "V4"),
    ("m/44'/607'/0'/0'/0'", TonAddrVersions.V5R1, "W5"),
    ("m/44'/607'/0'/0'/0'", TonAddrVersions.V4, "V4"),
]
OP_ORACLE = "0x420000000000000000000000000000000000000F"
SCROLL_ORACLE = "0x5300000000000000000000000000000000000002"


def read_seed_file(path):
    try:
        text = Path(path).read_text("utf-8-sig")
    except OSError as e:
        sys.exit(f"Can't read the recovery phrase file {path}: {e}")
    return parse_seed(text)


def parse_seed(text):
    passphrase = ""
    lines = []
    for line in text.splitlines():
        found = re.match(r"\s*passphrase\s*[:=]\s?(.*)$", line, re.I)
        if found:
            passphrase = found.group(1).rstrip("\r\n")
        else:
            lines.append(line)
    tokens = [t for t in re.split(r"[\s,;]+", " ".join(lines).lower()) if t and not re.fullmatch(r"\d+[.)]?", t)]
    return " ".join(tokens), passphrase


def ask_seed(path=None):
    path = path or os.environ.get("WALLETGATE_SEED_FILE")
    if path:
        words, passphrase = read_seed_file(path)
        if not Bip39MnemonicValidator().IsValid(words):
            sys.exit(f"{path} doesn't hold a valid 12/24-word recovery phrase. Check the words and their order.")
        print(f"Using the recovery phrase from {path}. Delete that file when you're done.")
        return Bip39SeedGenerator(words).Generate(passphrase)
    vault = vault_path()
    if vault.exists():
        saved = open_vault(vault)
        if saved:
            return Bip39SeedGenerator(saved[0]).Generate(saved[1])
    words = " ".join(getpass.getpass("Recovery phrase (typing is hidden): ").lower().split())
    if not Bip39MnemonicValidator().IsValid(words):
        sys.exit("That is not a valid BIP39 recovery phrase. Check the words and their order.")
    passphrase = getpass.getpass("Passphrase, if your wallet has one (else just press Enter): ")
    if not vault.exists() and confirm(f"Save it in a password-protected zip ({vault}) so next time you only type a password? [y/N]: "):
        save_vault(vault, words, passphrase)
    return Bip39SeedGenerator(words).Generate(passphrase)


def vault_path():
    return Path(os.environ.get("WALLETGATE_VAULT") or Path.home() / ".walletgate" / "seed.zip")


def confirm(prompt):
    return input(prompt).strip().lower() in ("y", "yes")


def save_vault(vault, words, passphrase):
    import pyzipper

    while True:
        password = getpass.getpass("New zip password (typing is hidden): ")
        if len(password) < 8:
            print("Use at least 8 characters.")
        elif getpass.getpass("Type it again: ") != password:
            print("They don't match, try again.")
        else:
            break
    vault.parent.mkdir(parents=True, exist_ok=True)
    text = words + (f"\npassphrase: {passphrase}" if passphrase else "") + "\n"
    with pyzipper.AESZipFile(vault, "w", compression=pyzipper.ZIP_DEFLATED, encryption=pyzipper.WZ_AES) as z:
        z.setpassword(password.encode())
        z.writestr("seed.txt", text)
    print(f"Saved to {vault} (AES-256). Forget the password and only your written-down words get you back in.")


def open_vault(vault):
    import pyzipper

    for _ in range(3):
        password = getpass.getpass(f"Password for {vault} (typing is hidden, Enter to type the phrase instead): ")
        if not password:
            return None
        try:
            with pyzipper.AESZipFile(vault) as z:
                z.setpassword(password.encode())
                words, passphrase = parse_seed(z.read("seed.txt").decode("utf-8"))
        except RuntimeError:
            print("Wrong password.")
            continue
        if not Bip39MnemonicValidator().IsValid(words):
            sys.exit(f"{vault} doesn't hold a valid recovery phrase. Delete it and save it again.")
        print(f"Unlocked the recovery phrase saved in {vault}.")
        return words, passphrase
    sys.exit("Wrong password 3 times.")


def kinds(family):
    return list(FAMILIES[family]["types"])


class Wallet:
    def __init__(self, seed, family, kind=None):
        self.family = family
        self.kind = kind
        self.taproot = None
        if family == "ltc" and kind == "p2tr":
            self.taproot = Bip32Slip10Secp256k1.FromSeed(seed).DerivePath(LTC_TAPROOT_PATH)
            xpub = self.taproot.PublicKey().ToExtended()
        else:
            if family == "evm":
                ctx = Bip44.FromSeed(seed, Bip44Coins.ETHEREUM)
            elif family == "tron":
                ctx = Bip44.FromSeed(seed, Bip44Coins.TRON)
            elif family in BIP44_COINS:
                ctx = Bip44.FromSeed(seed, BIP44_COINS[family])
            else:
                cls, coins = BIP[kind]
                ctx = cls.FromSeed(seed, coins.BITCOIN if family == "btc" else coins.LITECOIN)
            self.account = ctx.Purpose().Coin().Account(0)
            xpub = self.account.PublicKey().ToExtended()
        self.setting = f"{kind}:{xpub}" if kind and len(kinds(family)) > 1 else xpub
        self.key = hd.AccountKey(self.setting, family)
        self.id = self.key.id

    def node(self, index):
        if self.taproot:
            return self.taproot.ChildKey(0).ChildKey(index)
        return self.account.Change(Bip44Changes.CHAIN_EXT).AddressIndex(index)

    def address(self, index):
        if self.taproot:
            return P2TRAddrEncoder.EncodeKey(self.node(index).PublicKey().KeyObject(), hrp=FAMILIES["ltc"]["hrp"])
        return self.node(index).PublicKey().ToAddress().removeprefix("bitcoincash:")

    def key_hex(self, index):
        return self.node(index).PrivateKey().Raw().ToHex()

    def wif(self, index):
        if self.taproot:
            return WifEncoder.Encode(self.node(index).PrivateKey().Raw().ToBytes(), net_ver=LTC_WIF)
        return self.node(index).PrivateKey().ToWif()


class FoundWallet:
    def __init__(self, family, kind, setting):
        self.family = family
        self.kind = kind
        self.setting = setting
        self.key = hd.AccountKey(setting, family)

    def address(self, index):
        return self.key.address(index)


def _normal(address):
    address = address.strip()
    return address.lower() if address.lower().startswith(("bc1", "ltc1")) else address


def find_address(seed, family, target):
    target = _normal(target)
    root = Bip32Slip10Secp256k1.FromSeed(seed)
    paths = [f"m/{purpose}'/{coin}'/{account}'" for coin in COIN_TYPES[family]
             for purpose in (84, 49, 44, 86) for account in range(5)] + ["m/0'"]
    for path in paths:
        account = root.DerivePath(path)
        for chain in (0, 1):
            branch = account.ChildKey(chain)
            pubs = [branch.ChildKey(i).PublicKey().RawCompressed().ToBytes() for i in range(SEARCH_INDEXES)]
            for kind in kinds(family):
                if kind == "p2tr" and not path.startswith("m/86'"):
                    continue
                encoders = [lambda pub, kind=kind: hd.utxo_address(family, kind, pub)]
                if family == "ltc" and kind == "p2sh-p2wpkh":
                    encoders.append(lambda pub: c.b58encode_check(b"\x05" + c.hash160(b"\x00\x14" + c.hash160(pub))))
                for index, pub in enumerate(pubs):
                    if any(encode(pub) == target for encode in encoders):
                        return kind, path, chain, index, f"{kind}:{account.PublicKey().ToExtended()}"
    return None


def ask(prompt, count):
    while True:
        answer = input(prompt).strip()
        if answer.isdigit() and int(answer) <= count:
            return int(answer)
        if len(answer) > 20:
            return answer
        print(f"Type a number from 0 to {count}, or paste the address your app shows.")


def setup_utxo(seed, family, name):
    options = [Wallet(seed, family, kind) for kind in kinds(family)]
    print(f"\n{name}: which of these is the {name} address in your wallet app?")
    for number, wallet in enumerate(options, 1):
        print(f"  {number}) {wallet.address(0)}   {hd.TYPE_NAMES[wallet.kind]}")
    print(f"  0) don't take {name}")
    while True:
        answer = ask("Type the number, or paste your app's address if none matches: ", len(options))
        if answer == 0:
            return None
        if isinstance(answer, int):
            return options[answer - 1]
        found = match_pasted(seed, family, name, answer)
        if found:
            return found


def match_pasted(seed, family, name, answer):
    if answer.startswith("ltcmweb"):
        print("That is a private MWEB address, which can't be watched. Paste your app's normal Litecoin address.")
        return None
    print("Searching your wallet for it...")
    found = find_address(seed, family, answer)
    if not found:
        print(f"Not found in these words. Check you copied the {name} address of this same wallet, or type 0 to skip it.")
        return None
    kind, path, chain, index, setting = found
    if chain:
        print("That is a change address, not a receive address. Paste the address from the app's Receive screen.")
        return None
    print(f"Found it: {hd.TYPE_NAMES[kind]} address #{index} of {path}.")
    if index:
        print(f"Your app shows address #{index} because it moves on after each payment. That's fine: the")
        print("self-check shows #0, the first one, which your app showed before it moved on.")
    return FoundWallet(family, kind, setting)


def setup_ton(seed):
    root = Bip32Slip10Ed25519.FromSeed(seed)
    options = [TonAddrEncoder.EncodeKey(root.DerivePath(path).PublicKey().KeyObject(), version=version) for path, version, _ in TON_OPTIONS]
    print("\nTON: if your app keeps TON on these same words, it shows one of these. Which one?")
    for number, (address, (_, _, name)) in enumerate(zip(options, TON_OPTIONS), 1):
        print(f"  {number}) {address}   wallet {name}")
    print("  0) don't take TON")
    while True:
        answer = ask("Type the number, or paste your TON wallet address (Tonkeeper, MyTonWallet...): ", len(options))
        if answer == 0:
            return None
        if isinstance(answer, int):
            return options[answer - 1]
        try:
            pasted = hd.TonAddress(answer)
        except ValueError as e:
            print(f"That address doesn't look right: {e}. Copy it again from your wallet app.")
            continue
        return pasted.friendly


def setup_solana(seed):
    derived = Bip44.FromSeed(seed, Bip44Coins.SOLANA).Purpose().Coin().Account(0).Change(Bip44Changes.CHAIN_EXT).PublicKey().ToAddress()
    print("\nSolana: Phantom, Solflare and Trust Wallet show this address for these words:")
    print(f"  1) {derived}")
    print("  0) don't take Solana")
    while True:
        answer = ask("Type the number, or paste your Solana wallet address: ", 1)
        if answer == 0:
            return None
        if isinstance(answer, int):
            return derived
        try:
            return hd.SolanaAddress(answer).address()
        except ValueError as e:
            print(f"That address doesn't look right: {e}. Copy it again from your wallet app.")


def esplora_activity(family, addresses):
    for base in CHAINS[family].endpoints:
        try:
            total = 0
            for address in addresses:
                stats = requests.get(f"{base.rstrip('/')}/address/{address}", timeout=15).json()
                total += stats["chain_stats"]["tx_count"] + stats["mempool_stats"]["tx_count"]
            return total
        except Exception:
            continue
    return None


def detect_utxo(seed, family, name):
    options = [Wallet(seed, family, kind) for kind in kinds(family)]
    counts = [esplora_activity(family, [w.address(i) for i in range(DETECT_INDEXES)]) for w in options]
    default = options[0]
    if all(n is None for n in counts):
        print(f"\n{name}: couldn't reach a {name} explorer to see which address type your app uses.")
        return setup_utxo(seed, family, name)
    best = max(range(len(options)), key=lambda i: counts[i] or 0)
    if not counts[best]:
        print(f"\n{name}: these words have no {name} payments yet, so the blockchain can't tell which address your app shows.")
        return setup_utxo(seed, family, name)
    used = ", ".join(f"{hd.TYPE_NAMES[w.kind]} ({n} transactions)" for w, n in zip(options, counts) if n)
    print(f"{name}: your wallet has used {used}. Using {hd.TYPE_NAMES[options[best].kind]}.")
    return options[best]


def ton_activity(address):
    try:
        data = requests.get(f"{CHAINS['ton'].endpoints[0]}/addressInformation",
                            params={"address": address, "use_v2": "false"}, timeout=15).json()
    except Exception:
        return None
    used = data.get("last_transaction_lt") not in (None, "", "0")
    return data.get("status") == "active", used, int(data.get("balance") or 0)


def detect_ton(seed):
    root = Bip32Slip10Ed25519.FromSeed(seed)
    options = [(TonAddrEncoder.EncodeKey(root.DerivePath(path).PublicKey().KeyObject(), version=version), name)
               for path, version, name in TON_OPTIONS]
    states = []
    for address, _ in options:
        states.append(ton_activity(address) or (False, False, 0))
        time.sleep(1.1)
    best = max(range(len(options)), key=lambda i: states[i])
    if not any(states[best]):
        print("\nTON: no TON wallet on these words has been used yet, so the blockchain can't tell which one your app shows.")
        return setup_ton(seed)
    print(f"TON: found your {options[best][1]} wallet in use.")
    return options[best][0]


def detect_solana(seed):
    address = Bip44.FromSeed(seed, Bip44Coins.SOLANA).Purpose().Coin().Account(0).Change(Bip44Changes.CHAIN_EXT).PublicKey().ToAddress()
    print("Solana: using the address Phantom, Solflare and Trust Wallet show for these words.")
    return address


def cmd_setup(args):
    seed = ask_seed(args.seed_file)
    if args.ask:
        wallets = [w for w in (setup_utxo(seed, "btc", "Bitcoin"), setup_utxo(seed, "ltc", "Litecoin")) if w]
    else:
        print("\nChecking the blockchains to see which address types these words already use...")
        wallets = [w for w in (detect_utxo(seed, "btc", "Bitcoin"), detect_utxo(seed, "ltc", "Litecoin")) if w]
    wallets += [Wallet(seed, family) for family in ("doge", "bch", "zec", "evm", "tron")]
    evm_chains = ", ".join(ch.name for ch in CHAINS.values() if ch.family == "evm")
    print(f"\nEVM chains need nothing to choose: {evm_chains}")
    print("all share one key and the same address (WALLETGATE_EVM_KEY below). TRON has one standard address too.")
    for wallet in wallets:
        if hd.AccountKey(wallet.setting, wallet.family).address(0) != wallet.address(0):
            sys.exit(f"Self-check failed for {wallet.family}. Don't use these keys and report the problem.")
    if args.ask:
        ton_address = setup_ton(seed)
        solana_address = setup_solana(seed)
    else:
        ton_address = detect_ton(seed)
        solana_address = detect_solana(seed)

    print("\nPut these in the server's environment (or the WordPress settings page). They are PUBLIC keys:")
    print("they can make addresses but can't spend, so the server never holds your money.\n")
    for wallet in wallets:
        print(f"{FAMILIES[wallet.family]['env']}={wallet.setting}")
    if ton_address:
        print(f"WALLETGATE_TON_ADDRESS={ton_address}")
    if solana_address:
        print(f"WALLETGATE_SOLANA_ADDRESS={solana_address}")
    print("\nAfter deploying, run the self-check (gateway.self_check() or the admin page). It must show exactly")
    print("these addresses, which are also the FIRST address of each coin in your wallet app. Keep this table:\n")
    for wallet in wallets:
        print(f"  {hd.AccountKey(wallet.setting, wallet.family).label:28} {wallet.address(0)}")
    if ton_address:
        print(f"  {'TON':28} {ton_address}")
    if solana_address:
        print(f"  {'Solana':28} {solana_address}")
    print("\nThat first address is your main address: sweeps collect into it, and it pays the gas for sweeps.")
    print("Orders use index 1, 2, 3, ...")
    if ton_address:
        print("\nTON needs no preparation: use your own wallet address, never an exchange deposit address.")
        print("TON USDT payments land in the same wallet.")
    if not args.ask:
        print("\nCompare the table with your wallet app. If one coin shows a different address there (another")
        print("address type, account or TON wallet), run `walletgate-tools setup --ask` and paste that address.")


def cmd_keys(args):
    utxo = args.family in ("btc", "ltc")
    if utxo and args.type not in kinds(args.family):
        sys.exit(f"--type must be one of: {', '.join(kinds(args.family))}")
    wallet = Wallet(ask_seed(args.seed_file), args.family, args.type if utxo else None)
    print("\nAnyone who sees these keys can take the money on them. Don't share or store them.\n")
    for index in args.indexes:
        node = wallet.node(index)
        if utxo:
            key = ELECTRUM_PREFIX[args.type] + wallet.wif(index)
        elif args.family in BIP44_COINS:
            key = wallet.wif(index)
        else:
            key = wallet.key_hex(index)
        print(f"#{index}  {wallet.address(index)}  {key}")


def show(units, decimals):
    return format(Decimal(units).scaleb(-decimals).normalize(), "f")


def load_targets(args, chain, wallet):
    if args.indexes:
        return [(i, None) for i in args.indexes]
    if args.from_file:
        rows = json.loads(Path(args.from_file).read_text("utf-8"))
    else:
        store = walletgate.open_store(args.store)
        rows = [
            {"index": o["index"], "address": o["address"], "account": o["account"]}
            for o in store.find(None, network=chain, limit=1_000_000)
            if o["status"] not in ACTIVE and int(o.get("received") or 0) > 0
        ]
    seen = {}
    for row in rows:
        if row.get("account") and row["account"] != wallet.id:
            continue
        seen[int(row["index"])] = row["address"]
    if not seen:
        print(f"No paid {chain} orders for this wallet. Wrong recovery phrase or passphrase? You can also list --indexes.")
    return sorted(seen.items())


def scan(wallet, gap, used):
    found, empty, index = [], 0, 1
    while empty < gap:
        address = wallet.address(index)
        if used(address):
            found.append((index, address))
            empty = 0
        else:
            empty += 1
        index += 1
    print(f"Scanned #1 to #{index - 1}, stopped after {gap} unused in a row: {len(found)} used.")
    return found


def matching(wallet, index, address):
    if index == 0:
        print("#0 is your main address, skipped.")
        return None
    derived = wallet.address(index)
    if address and derived.lower() != address.lower():
        print(f"#{index}: the store says {address} but this wallet makes {derived}. Wrong phrase or passphrase? Skipped.")
        return None
    return derived


class Evm:
    def __init__(self, chain):
        self.chain = chain
        self.url = chain.endpoints[0]
        self.chain_id = int(self.rpc("eth_chainId"), 16)
        if self.chain_id != chain.chain_id:
            sys.exit(f"{self.url} is chain {self.chain_id}, expected {chain.chain_id}")

    def rpc(self, method, *params):
        reply = requests.post(self.url, json={"jsonrpc": "2.0", "id": 1, "method": method, "params": list(params)}, timeout=30).json()
        if "error" in reply:
            raise RuntimeError(f"{method}: {reply['error']}")
        return reply["result"]

    def balance(self, address):
        return int(self.rpc("eth_getBalance", address, "latest"), 16)

    def token_balance(self, contract, address):
        return int(self.rpc("eth_call", {"to": contract, "data": "0x70a08231" + address[2:].lower().rjust(64, "0")}, "latest"), 16)

    def estimate(self, tx, fallback):
        try:
            return int(self.rpc("eth_estimateGas", tx), 16) * 13 // 10
        except Exception:
            return fallback

    def l1_fee(self):
        oracle = {"op": OP_ORACLE, "scroll": SCROLL_ORACLE}.get(self.chain.l1_fee)
        if not oracle:
            return 0
        sample = "ff" * 120
        data = "0x49948e0e" + "20".rjust(64, "0") + format(len(sample) // 2, "064x") + sample.ljust(256, "0")
        return int(self.rpc("eth_call", {"to": oracle, "data": data}, "latest"), 16) * 3 // 2

    def send(self, key_hex, to, gas, gas_price, value=0, data="0x"):
        from eth_account import Account
        from eth_utils import to_checksum_address

        account = Account.from_key(key_hex)
        tx = {"to": to_checksum_address(to), "value": value, "data": data, "gas": gas, "gasPrice": gas_price,
              "nonce": int(self.rpc("eth_getTransactionCount", account.address, "pending"), 16), "chainId": self.chain_id}
        signed = account.sign_transaction(tx)
        raw = getattr(signed, "raw_transaction", None) or signed.rawTransaction
        txid = self.rpc("eth_sendRawTransaction", "0x" + bytes(raw).hex())
        for _ in range(90):
            time.sleep(2)
            receipt = self.rpc("eth_getTransactionReceipt", txid)
            if receipt:
                if receipt.get("status") != "0x1":
                    raise RuntimeError(f"transaction {txid} failed")
                return txid
        raise RuntimeError(f"transaction {txid} is not mined after 3 minutes, check it on the explorer")


def sweep_evm(chain, wallet, targets, to, go, gap):
    from eth_utils import is_address, to_checksum_address

    rpc = Evm(chain)
    main_key = wallet.key_hex(0)
    to = to or wallet.address(0)
    if not is_address(to):
        sys.exit(f"{to} is not a valid address")
    to = to_checksum_address(to)
    gas_price = int(rpc.rpc("eth_gasPrice"), 16) * 12 // 10
    tokens = [coin for coin in COINS.values() if coin.chain == chain.id and coin.contract and coin.symbol != chain.gas]
    l1 = rpc.l1_fee()
    if targets is None:
        targets = scan(wallet, gap, lambda a: rpc.balance(a) or int(rpc.rpc("eth_getTransactionCount", a, "latest"), 16)
                       or any(rpc.token_balance(t.contract, a) for t in tokens))
    for index, address in targets:
        address = matching(wallet, index, address)
        if not address:
            continue
        key = wallet.key_hex(index)
        for token in tokens:
            amount = rpc.token_balance(token.contract, address)
            if not amount:
                continue
            data = "0xa9059cbb" + to[2:].lower().rjust(64, "0") + format(amount, "064x")
            gas = rpc.estimate({"from": address, "to": token.contract, "data": data}, 120_000)
            print(f"#{index} {address}: {show(amount, token.decimals)} {token.symbol} -> {to}")
            if not go:
                continue
            fee = gas * gas_price + l1
            have = rpc.balance(address)
            if have < fee:
                txid = rpc.send(main_key, address, 21_000, gas_price, value=fee - have)
                print(f"   gas {show(fee - have, 18)} {chain.gas} sent from your main address: {txid}")
            print(f"   done: {rpc.send(key, token.contract, gas, gas_price, data=data)}")
        have = rpc.balance(address)
        gas = rpc.estimate({"from": address, "to": to, "value": hex(have)}, 21_000)
        cost = gas * gas_price + l1
        if have > 3 * cost:
            print(f"#{index} {address}: {show(have - cost, 18)} {chain.gas} -> {to}")
            if go:
                print(f"   done: {rpc.send(key, to, gas, gas_price, value=have - cost)}")


def sweep_tron(chain, wallet, targets, to, go, fee_trx, api_key, gap):
    from tronpy import Tron
    from tronpy.exceptions import AddressNotFound
    from tronpy.keys import PrivateKey, is_base58check_address
    from tronpy.providers import HTTPProvider

    url = chain.endpoints[0]
    client = Tron(HTTPProvider(url, api_key=api_key if api_key and "trongrid.io" in url else None))
    usdt = next(coin for coin in COINS.values() if coin.chain == "tron" and coin.contract)
    contract = client.get_contract(usdt.contract)
    main_key = PrivateKey(bytes.fromhex(wallet.key_hex(0)))
    main = main_key.public_key.to_base58check_address()
    to = to or main
    if not is_base58check_address(to):
        sys.exit(f"{to} is not a valid TRON address")

    def trx(address):
        try:
            return Decimal(client.get_account_balance(address))
        except AddressNotFound:
            return Decimal(0)

    def used(address):
        try:
            client.get_account(address)
            return True
        except AddressNotFound:
            return bool(contract.functions.balanceOf(address))

    if targets is None:
        targets = scan(wallet, gap, used)
    for index, address in targets:
        address = matching(wallet, index, address)
        if not address:
            continue
        key = PrivateKey(bytes.fromhex(wallet.key_hex(index)))
        amount = contract.functions.balanceOf(address)
        if amount:
            print(f"#{index} {address}: {show(amount, usdt.decimals)} USDT -> {to}")
            if go:
                have = trx(address)
                if have < fee_trx:
                    top_up = int((fee_trx - have) * 1_000_000)
                    client.trx.transfer(main, address, top_up).build().sign(main_key).broadcast().wait()
                    print(f"   {top_up / 1_000_000} TRX for fees sent from your main address")
                result = (contract.functions.transfer(to, amount).with_owner(address)
                          .fee_limit(int(fee_trx * 1_000_000)).build().sign(key).broadcast().wait())
                if result.get("receipt", {}).get("result") != "SUCCESS":
                    raise RuntimeError(f"USDT transfer failed: {result}")
                print(f"   done: {result['id']}")
        left = trx(address)
        if left > Decimal("1.5"):
            back = int((left - Decimal(1)) * 1_000_000)
            print(f"#{index} {address}: {back / 1_000_000} TRX -> {to if not amount else main}")
            if go:
                client.trx.transfer(address, to if not amount else main, back).build().sign(key).broadcast().wait()


def cmd_sweep(args):
    chain = CHAINS.get(args.chain)
    if not chain or chain.family not in ("evm", "tron"):
        sys.exit(f"sweep works for: {', '.join(c.id for c in CHAINS.values() if c.family in ('evm', 'tron'))}")
    if args.api:
        import dataclasses

        chain = dataclasses.replace(chain, endpoints=tuple(args.api.split()))
    wallet = Wallet(ask_seed(args.seed_file), chain.family)
    targets = None if args.scan else load_targets(args, chain.id, wallet)
    if not args.go:
        print("\nDry run, nothing is sent. Add --go to move the funds.\n")
    if chain.family == "tron":
        sweep_tron(chain, wallet, targets, args.to, args.go, args.tron_fee, args.trongrid_key, args.scan)
    else:
        sweep_evm(chain, wallet, targets, args.to, args.go, args.scan)
    print("\nFinished.")


def main(argv=None):
    parser = argparse.ArgumentParser(prog="walletgate-tools", description=USAGE, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    setup = sub.add_parser("setup", help="print the public keys and addresses for the server")
    setup.add_argument("--ask", action="store_true", help="choose the address types yourself instead of detecting them on the blockchains")
    keys = sub.add_parser("keys", help="print the private key of order addresses")
    keys.add_argument("family", choices=["btc", "ltc", "doge", "bch", "zec", "evm", "tron"])
    keys.add_argument("indexes", nargs="+", type=int)
    keys.add_argument("--type", default="p2wpkh", help="BTC/LTC address type chosen in setup: p2wpkh, p2tr, p2sh-p2wpkh, p2pkh")
    sweep = sub.add_parser("sweep", help="collect paid orders into your main address")
    sweep.add_argument("chain")
    sweep.add_argument("--to", help="send here instead of your main address (index 0)")
    source = sweep.add_mutually_exclusive_group()
    source.add_argument("--store", help="the store URL your app uses, e.g. sqlite:///walletgate.db (default: WALLETGATE_STORE)")
    source.add_argument("--from", dest="from_file", help="a JSON file from gateway.export_paid(chain)")
    source.add_argument("--indexes", nargs="+", type=int, help="sweep these indexes instead")
    source.add_argument("--scan", nargs="?", const=50, type=int, metavar="GAP",
                        help="find used addresses on the blockchain itself, stopping after GAP unused in a row (default 50)")
    sweep.add_argument("--api", help="your own RPC URL instead of the public one")
    sweep.add_argument("--tron-fee", type=Decimal, default=Decimal(30), help="TRX budget per USDT transfer (default 30, unused TRX comes back)")
    sweep.add_argument("--trongrid-key", help="TronGrid API key if you use api.trongrid.io")
    sweep.add_argument("--go", action="store_true", help="really send; without it this is a dry run")
    for command in (setup, keys, sweep):
        command.add_argument("--seed-file", help="read the recovery phrase from this text file instead of typing it (default: WALLETGATE_SEED_FILE)")
    args = parser.parse_args(argv)
    try:
        {"setup": cmd_setup, "keys": cmd_keys, "sweep": cmd_sweep}[args.command](args)
    except (KeyboardInterrupt, EOFError):
        sys.exit("\nCancelled.")


if __name__ == "__main__":
    main()
