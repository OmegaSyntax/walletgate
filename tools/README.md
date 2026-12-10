# walletgate-tools

The owner's command line tool for [walletgate](https://github.com/OmegaSyntax/walletgate). Run it on **your own
computer**, never on the server: some commands ask for your wallet's recovery phrase.

```
pip install walletgate-tools
```

- `walletgate-tools setup` turns your 12 or 24 words into the **public** keys and addresses the server needs, and
  prints a ready `.env` block. Nothing secret goes to the server.
- `walletgate-tools sweep <chain>` moves money from paid order addresses into your main address (index 0) on EVM
  chains and TRON. It is a dry run unless you add `--go`.
- `walletgate-tools keys btc|ltc|evm|tron INDEX ...` prints the private keys of single order addresses, in Electrum
  import format for Bitcoin and Litecoin.

Run `walletgate-tools <command> --help` for every option. The full guide is
[docs/SETUP.md](https://github.com/OmegaSyntax/walletgate/blob/main/docs/SETUP.md).

If a customer paid and your wallet shows nothing, see [Where is my money?](https://github.com/OmegaSyntax/walletgate/blob/main/docs/GETTING-PAID.md).
