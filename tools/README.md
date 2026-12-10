# walletgate-tools

The owner's command line tool for [walletgate](https://github.com/OmegaSyntax/walletgate). Run it on **your own
computer**, never on the server: some commands ask for your wallet's recovery phrase.

```
pip install walletgate-tools
```

- `walletgate-tools setup` turns your 12 or 24 words into the **public** keys and addresses the server needs, and
  prints a ready `.env` block. It checks the blockchains to find which address types your wallet already uses; for a
  coin with no payments yet it shows the addresses and you pick the one your app shows (or paste it). `setup --ask`
  always lets you choose. Nothing secret goes to the server.
- `walletgate-tools sweep <chain>` moves money from paid order addresses into your main address (index 0) on EVM
  chains and TRON. It is a dry run unless you add `--go`.
- `walletgate-tools keys btc|ltc|doge|bch|zec|evm|tron INDEX ...` prints the private keys of single order addresses,
  in Electrum import format for Bitcoin and Litecoin and WIF for Dogecoin, Bitcoin Cash and Zcash.

Every command asks for your recovery phrase. To skip typing it, save it in a text file and add `--seed-file words.txt`
(or set `WALLETGATE_SEED_FILE`). One line, one word per line, numbered or comma-separated all work; a line
`passphrase: …` sets the passphrase. Delete the file when you're done: anyone who reads it owns your wallet.

Run `walletgate-tools <command> --help` for every option. The full guide is
[docs/SETUP.md](https://github.com/OmegaSyntax/walletgate/blob/main/docs/SETUP.md).

If a customer paid and your wallet shows nothing, see [Where is my money?](https://github.com/OmegaSyntax/walletgate/blob/main/docs/GETTING-PAID.md).
