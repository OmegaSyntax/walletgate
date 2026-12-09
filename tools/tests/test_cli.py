import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent / "python"))

from walletgate_tools import cli

MNEMONIC = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"


@pytest.fixture
def seed(monkeypatch):
    answers = iter([MNEMONIC, ""])
    monkeypatch.setattr(cli.getpass, "getpass", lambda prompt="": next(answers))


def feed(monkeypatch, *lines):
    lines = iter(lines)
    monkeypatch.setattr("builtins.input", lambda prompt="": next(lines))


def test_setup_prints_public_settings_and_the_check_table(seed, monkeypatch, capsys):
    feed(monkeypatch, "1", "0", "2")
    cli.main(["setup"])
    out = capsys.readouterr().out
    assert "WALLETGATE_BTC_KEY=p2wpkh:zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs" in out
    assert "WALLETGATE_LTC_KEY" not in out
    assert "WALLETGATE_EVM_KEY=xpub6DCoCpSuQZB2jawqnGMEPS63ePKWkwWPH4TU45Q7LPXWuNd8TMtVxRrgjtEshuqpK3mdhaWHPFsBngh5GFZaM6si3yZdUsT8ddYM3PwnATt" in out
    assert "WALLETGATE_TRON_KEY=xpub6D1AabNHCupeiLM65ZR9UStMhJ1vCpyV4XbZdyhMZBiJXALQtmn9p42VTQckoHVn8WNqS7dqnJokZHAHcHGoaQgmv8D45oNUKx6DZMNZBCd" in out
    assert "WALLETGATE_TON_ADDRESS=UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY" in out
    assert "0x9858EfFD232B4033E47d90003D41EC34EcaEda94" in out
    assert "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu" in out
    assert "xprv" not in out and "abandon" not in out


def test_setup_finds_a_pasted_address_the_app_moved_on_to(seed, monkeypatch, capsys):
    feed(monkeypatch, "bc1qhxgzmkmwvrlwvlfn4qe57lx2qdfg8phycnsarn", "M7wtsL7wSHDBJVMWWhtQfTMSYYkyooAAXM", "0")
    cli.main(["setup"])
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
