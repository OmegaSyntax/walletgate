import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent / "python"))

from walletgate_tools import cli

MNEMONIC = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"


@pytest.fixture(autouse=True)
def no_vault(tmp_path, monkeypatch):
    monkeypatch.setenv("WALLETGATE_VAULT", str(tmp_path / "vault" / "seed.zip"))
    monkeypatch.setattr(cli, "confirm", lambda prompt: False)


@pytest.fixture
def seed(monkeypatch):
    answers = iter([MNEMONIC, ""])
    monkeypatch.setattr(cli.getpass, "getpass", lambda prompt="": next(answers))


def feed(monkeypatch, *lines):
    lines = iter(lines)
    monkeypatch.setattr("builtins.input", lambda prompt="": next(lines))


def test_setup_prints_public_settings_and_the_check_table(seed, monkeypatch, capsys):
    feed(monkeypatch, "1", "0", "2", "1")
    cli.main(["setup", "--ask"])
    out = capsys.readouterr().out
    assert "WALLETGATE_DOGE_KEY=dgub" in out and "WALLETGATE_BCH_KEY=xpub" in out and "WALLETGATE_ZEC_KEY=xpub" in out
    assert "WALLETGATE_SOLANA_ADDRESS=HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk" in out
    assert "DBus3bamQjgJULBJtYXpEzDWQRwF5iwxgC" in out and "qqyx49mu0kkn9ftfj6hje6g2wfer34yfnq5tahq3q6" in out
    assert "t1XVXWCvpMgBvUaed4XDqWtgQgJSu1Ghz7F" in out
    assert "WALLETGATE_BTC_KEY=p2wpkh:zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs" in out
    assert "WALLETGATE_LTC_KEY" not in out
    assert "WALLETGATE_EVM_KEY=xpub6DCoCpSuQZB2jawqnGMEPS63ePKWkwWPH4TU45Q7LPXWuNd8TMtVxRrgjtEshuqpK3mdhaWHPFsBngh5GFZaM6si3yZdUsT8ddYM3PwnATt" in out
    assert "WALLETGATE_TRON_KEY=xpub6D1AabNHCupeiLM65ZR9UStMhJ1vCpyV4XbZdyhMZBiJXALQtmn9p42VTQckoHVn8WNqS7dqnJokZHAHcHGoaQgmv8D45oNUKx6DZMNZBCd" in out
    assert "WALLETGATE_TON_ADDRESS=UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY" in out
    assert "0x9858EfFD232B4033E47d90003D41EC34EcaEda94" in out
    assert "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu" in out
    assert "xprv" not in out and "abandon" not in out


def test_setup_finds_a_pasted_address_the_app_moved_on_to(seed, monkeypatch, capsys):
    feed(monkeypatch, "bc1qhxgzmkmwvrlwvlfn4qe57lx2qdfg8phycnsarn", "M7wtsL7wSHDBJVMWWhtQfTMSYYkyooAAXM", "0", "0")
    cli.main(["setup", "--ask"])
    out = capsys.readouterr().out
    assert "Found it: Native SegWit address #7 of m/84'/0'/0'" in out
    assert "Found it: Nested SegWit address #0 of m/49'/2'/0'" in out
    assert "WALLETGATE_LTC_KEY=p2sh-p2wpkh:" in out
    assert "WALLETGATE_TON_ADDRESS" not in out


def test_keys_prints_electrum_format(seed, capsys):
    cli.main(["keys", "btc", "0", "--type", "p2wpkh"])
    out = capsys.readouterr().out
    assert "#0  bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu  p2wpkh:KyZpNDKnfs94vbrwhJneDi77V6jF64PWPF8x5cdJb8ifgg2DUc9d" in out


def test_sweep_refuses_addresses_from_another_wallet(seed, tmp_path, monkeypatch, capsys):
    export = tmp_path / "paid.json"
    export.write_text(json.dumps([{"order_id": "x", "index": 3, "address": "0x0000000000000000000000000000000000000001", "coin": "usdtbep"}]))
    monkeypatch.setattr(cli.Evm, "__init__", lambda self, chain: setattr(self, "chain", chain))
    monkeypatch.setattr(cli.Evm, "rpc", lambda self, method, *p: "0x1")
    cli.main(["sweep", "bsc", "--from", str(export)])
    out = capsys.readouterr().out
    assert "Wrong phrase or passphrase? Skipped." in out and "Dry run" in out


def test_keys_prints_wif_for_the_new_utxo_coins(seed, capsys):
    cli.main(["keys", "doge", "0"])
    out = capsys.readouterr().out
    line = next(l for l in out.splitlines() if l.startswith("#0"))
    assert "DBus3bamQjgJULBJtYXpEzDWQRwF5iwxgC" in line and line.split()[-1].startswith("Q")


@pytest.mark.parametrize("content", [
    MNEMONIC + "\n",
    "\ufeff" + "\n".join(MNEMONIC.split()) + "\n",
    " ".join(f"{i}. {w}" for i, w in enumerate(MNEMONIC.upper().split(), 1)),
    ", ".join(MNEMONIC.split()) + "\r\n\r\n",
])
def test_seed_file_is_read_in_any_common_layout(tmp_path, monkeypatch, capsys, content):
    path = tmp_path / "words.txt"
    path.write_text(content, encoding="utf-8")
    monkeypatch.setattr(cli.getpass, "getpass", lambda prompt="": pytest.fail("asked to type the phrase"))
    cli.main(["keys", "evm", "0", "--seed-file", str(path)])
    out = capsys.readouterr().out
    assert "0x9858EfFD232B4033E47d90003D41EC34EcaEda94" in out and "Delete that file" in out


def test_seed_file_passphrase_line_and_env_var(tmp_path, monkeypatch, capsys):
    path = tmp_path / "words.txt"
    path.write_text(MNEMONIC + "\npassphrase: secret words\n", encoding="utf-8")
    monkeypatch.setenv("WALLETGATE_SEED_FILE", str(path))
    cli.main(["keys", "evm", "0"])
    out = capsys.readouterr().out
    assert "0x9858EfFD232B4033E47d90003D41EC34EcaEda94" not in out and "#0  0x" in out


def test_bad_seed_file_is_refused(tmp_path):
    path = tmp_path / "words.txt"
    path.write_text("abandon abandon about", encoding="utf-8")
    with pytest.raises(SystemExit, match="valid 12/24-word"):
        cli.main(["keys", "evm", "0", "--seed-file", str(path)])


def test_setup_detects_used_address_types_without_asking(seed, monkeypatch, capsys):
    monkeypatch.setattr("builtins.input", lambda prompt="": pytest.fail("setup asked a question"))
    monkeypatch.setattr(cli.time, "sleep", lambda s: None)
    words = cli.Bip39SeedGenerator(MNEMONIC).Generate("")
    taproot = cli.Wallet(words, "btc", "p2tr").address(3)
    legacy_ltc = cli.Wallet(words, "ltc", "p2pkh").address(0)
    monkeypatch.setattr(cli, "esplora_activity", lambda family, addresses: 4 if taproot in addresses else (2 if legacy_ltc in addresses else 0))
    seen = []

    def ton(address):
        seen.append(address)
        return (True, True, 5) if len(seen) == 2 else (False, False, 0)

    monkeypatch.setattr(cli, "ton_activity", ton)
    cli.main(["setup"])
    out = capsys.readouterr().out
    assert "Bitcoin: your wallet has used Taproot (4 transactions). Using Taproot." in out
    assert "WALLETGATE_BTC_KEY=p2tr:xpub" in out
    assert "Litecoin: your wallet has used Legacy (2 transactions). Using Legacy." in out and "WALLETGATE_LTC_KEY=p2pkh:xpub" in out
    assert "TON: found your V4 wallet in use." in out and f"WALLETGATE_TON_ADDRESS={seen[1]}" in out
    assert "WALLETGATE_SOLANA_ADDRESS=HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk" in out


def test_setup_asks_for_the_app_address_when_nothing_was_used(seed, monkeypatch, capsys):
    feed(monkeypatch, "2", "1", "1")
    monkeypatch.setattr(cli.time, "sleep", lambda s: None)
    monkeypatch.setattr(cli, "esplora_activity", lambda family, addresses: 0)
    monkeypatch.setattr(cli, "ton_activity", lambda address: (False, False, 0))
    cli.main(["setup"])
    out = capsys.readouterr().out
    assert "Bitcoin: these words have no Bitcoin payments yet, so the blockchain can't tell" in out
    assert "Bitcoin: which of these is the Bitcoin address in your wallet app?" in out
    assert "WALLETGATE_BTC_KEY=p2tr:xpub" in out
    assert "WALLETGATE_LTC_KEY=p2wpkh:zpub" in out
    assert "TON: no TON wallet on these words has been used yet" in out


def test_setup_skips_a_coin_on_zero(seed, monkeypatch, capsys):
    feed(monkeypatch, "0", "0", "0")
    monkeypatch.setattr(cli.time, "sleep", lambda s: None)
    monkeypatch.setattr(cli, "esplora_activity", lambda family, addresses: None)
    monkeypatch.setattr(cli, "ton_activity", lambda address: None)
    cli.main(["setup"])
    out = capsys.readouterr().out
    assert "couldn't reach a Bitcoin explorer" in out
    assert "WALLETGATE_BTC_KEY" not in out and "WALLETGATE_LTC_KEY" not in out and "WALLETGATE_TON_ADDRESS" not in out
    assert "WALLETGATE_EVM_KEY=" in out


def test_litecoin_taproot_is_listed_found_and_exported(seed, monkeypatch, capsys):
    feed(monkeypatch, "0", "ltc1puht8rk95c53q3u9w3pf9h3jfcutcrl9lxc7rqsdthjrse4k6sn7q9tuqm9", "0", "0")
    cli.main(["setup", "--ask"])
    out = capsys.readouterr().out
    assert "2) ltc1puht8rk95c53q3u9w3pf9h3jfcutcrl9lxc7rqsdthjrse4k6sn7q9tuqm9   Taproot" in out
    assert "Found it: Taproot address #0 of m/86'/2'/0'." in out
    assert "WALLETGATE_LTC_KEY=p2tr:xpub6D39rno4TW2oi3tG" in out
    assert any(l.split() == ["Litecoin", "(Taproot)", "ltc1puht8rk95c53q3u9w3pf9h3jfcutcrl9lxc7rqsdthjrse4k6sn7q9tuqm9"] for l in out.splitlines())


def test_litecoin_taproot_key_is_a_litecoin_wif(monkeypatch, capsys):
    answers = iter([MNEMONIC, ""])
    monkeypatch.setattr(cli.getpass, "getpass", lambda prompt="": next(answers))
    cli.main(["keys", "ltc", "0", "--type", "p2tr"])
    line = next(l for l in capsys.readouterr().out.splitlines() if l.startswith("#0"))
    assert "ltc1puht8rk95c53q3u9w3pf9h3jfcutcrl9lxc7rqsdthjrse4k6sn7q9tuqm9" in line and line.split()[-1][0] == "T"


def test_vault_saves_then_unlocks_with_password(tmp_path, monkeypatch, capsys):
    vault = tmp_path / "vault" / "seed.zip"
    monkeypatch.setattr(cli, "confirm", lambda prompt: True)
    answers = iter([MNEMONIC, "pass phrase", "short", "longpassword", "nomatch", "longpassword", "longpassword"])
    monkeypatch.setattr(cli.getpass, "getpass", lambda prompt="": next(answers))
    cli.main(["keys", "evm", "0"])
    first = capsys.readouterr().out
    assert vault.exists() and MNEMONIC.encode() not in vault.read_bytes()
    answers = iter(["wrong", "longpassword"])
    monkeypatch.setattr(cli.getpass, "getpass", lambda prompt="": next(answers))
    cli.main(["keys", "evm", "0"])
    second = capsys.readouterr().out
    assert "Wrong password." in second and "Unlocked" in second
    assert first.splitlines()[-1] == second.splitlines()[-1]
    assert "0x9858EfFD232B4033E47d90003D41EC34EcaEda94" not in second


def test_vault_enter_skips_to_typing(tmp_path, monkeypatch, capsys):
    answers = iter(["longpassword", "longpassword"])
    monkeypatch.setattr(cli.getpass, "getpass", lambda prompt="": next(answers))
    cli.save_vault(cli.vault_path(), "abandon " * 11 + "about", "")
    answers = iter(["", MNEMONIC, ""])
    monkeypatch.setattr(cli.getpass, "getpass", lambda prompt="": next(answers))
    cli.main(["keys", "evm", "0"])
    assert "0x9858EfFD232B4033E47d90003D41EC34EcaEda94" in capsys.readouterr().out


def test_sweep_scan_stops_after_gap(seed, monkeypatch, capsys):
    monkeypatch.setattr(cli.Evm, "__init__", lambda self, chain: setattr(self, "chain", chain))
    monkeypatch.setattr(cli.Evm, "l1_fee", lambda self: 0)
    words = cli.Bip39SeedGenerator(MNEMONIC).Generate("")
    wallet = cli.Wallet(words, "evm")
    paid = {wallet.address(2), wallet.address(9)}
    swept = wallet.address(5)
    monkeypatch.setattr(cli.Evm, "balance", lambda self, a: 0)
    monkeypatch.setattr(cli.Evm, "token_balance", lambda self, contract, a: 10**18 if a in paid else 0)
    monkeypatch.setattr(cli.Evm, "estimate", lambda self, tx, fallback: fallback)
    monkeypatch.setattr(cli.Evm, "rpc", lambda self, method, *p: "0x1" if method == "eth_getTransactionCount" and p[0] == swept else "0x0" if method == "eth_getTransactionCount" else "0x1")
    cli.main(["sweep", "bsc", "--scan", "5"])
    out = capsys.readouterr().out
    assert "Scanned #1 to #14, stopped after 5 unused in a row: 3 used." in out
    assert f"#2 {wallet.address(2)}" in out and f"#9 {wallet.address(9)}" in out and f"#5 {swept}" not in out
