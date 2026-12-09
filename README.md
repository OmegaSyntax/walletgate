# walletgate

Self-custody crypto payments that live **inside** your bot or website. There is no payment server, no gateway
account, no daemon and no Docker stack. The money goes straight from the customer to **your own wallet**.

- Each order gets a fresh address from your wallet's **public** key (xpub), or your wallet address plus a memo
  on chains where that is the only way.
- walletgate reads public blockchain data through keyless public endpoints (or your own node) and tells your code when
  an order is paid.
- The server never holds a private key. It can make addresses, never spend.

One behaviour, three native libraries: **Python** (`pip install walletgate`), **Node.js / TypeScript**
(`npm install walletgate`) and **PHP 8.1+** (`composer require walletgate/walletgate`, works on cheap shared hosting with only
`bcmath`). There is also a checkout widget, an owner CLI for setup and sweeping, and examples for aiogram, FastAPI,
Flask, Express, Next.js, plain PHP, Laravel and WooCommerce. MIT licensed.

> Status: **0.1, tier 1 chains.** All three libraries pass the same test vectors and life-cycle scenarios. See
> [What is verified](#what-is-verified-and-what-isnt) before taking real money.

## 5-minute quick start

1. On your own computer (not the server): `pip install walletgate-tools`, then `walletgate-tools setup`. Type your wallet's
   recovery phrase; it prints public settings such as `WALLETGATE_EVM_KEY=xpub…` and the first address of each coin.
2. Put those lines in your server's environment.
3. In your app:

```python
from walletgate import Gateway

gateway = Gateway.from_env()

@gateway.on_paid
def deliver(order):
    print("paid:", order["ref"])

order = gateway.create_order(usd=4, coin="usdttrc", ref="user42:plan-month", customer_id="42")
print(f"Send {order['amount']} {order['symbol']} on {order['chain_name']} to {order['address']}")
gateway.start()
```

```js
const { Gateway } = require("walletgate");
const gateway = Gateway.fromEnv();
gateway.onPaid(async (order) => console.log("paid:", order.ref));
const order = await gateway.createOrder({ usd: 4, coin: "usdttrc", ref: "user42:plan-month", customerId: "42" });
gateway.start();
```

```php
$gateway = Walletgate\Gateway::fromEnv();
$gateway->onPaid(fn (array $order) => deliver($order['ref']));
$order = $gateway->createOrder(usd: 4, coin: 'usdttrc', ref: 'user42:plan-month', customerId: '42');
// status endpoint: $gateway->checkOrder($id); cron: php vendor/bin/walletgate-check walletgate.php
```

4. Run `self_check()` and compare each address with the first address in your wallet app. Then make a $1 test payment
   on each chain you turn on.

The full merchant guide, written for shop and bot owners: **[docs/SETUP.md](docs/SETUP.md)**.

## Chains

| tier | chain | coins | model |
|---|---|---|---|
| 1 | TRON | USDT, TRX | address per order |
| 1 | BNB Smart Chain | USDT, USDC, BNB | address per order |
| 1 | Polygon | USDT (USDT0), USDC, POL | address per order |
| 1 | Base | USDC, ETH | address per order |
| 1 | Arbitrum One | USDC, USDT (USDT0), ETH | address per order |
| 1 | OP Mainnet | USDC, USDT (USDT0), ETH | address per order |
| 1 | Avalanche C-Chain | USDC, USDT, AVAX | address per order |
| 1 | Sonic | USDC, S | address per order |
| 1 | Celo | USDC, USDT, CELO | address per order |
| 1 | Linea | USDC, ETH | address per order |
| 1 | ZKsync Era | USDC, ETH | address per order |
| 1 | Scroll | ETH | address per order |
| 1 | Mantle | USDT (USDT0), MNT | address per order |
| 1 | Unichain | USDC, USDT (USDT0), ETH | address per order |
| 1 | World Chain | USDC, ETH | address per order |
| 1 | Gnosis | xDAI | address per order |
| 1 | Ethereum | USDT, USDC, ETH | address per order |
| 1 | Litecoin | LTC | address per order |
| 1 | Bitcoin | BTC (native SegWit, Taproot, nested SegWit, legacy) | address per order |
| 1 | TON | TON, USDT | your address + memo |
| 2 (planned) | Solana, XRP Ledger, Stellar, Algorand | SOL/XRP/XLM/ALGO, USDC, USDT, RLUSD | your address + memo/tag |
| 2 (planned) | Cosmos Hub, Noble, Dogecoin, Bitcoin Cash, Dash | ATOM, USDC, DOGE, BCH, DASH | address per order |
| 3 (planned) | Hedera, Cardano, Kaspa, Zcash (transparent) | HBAR, USDC, ADA, KAS, ZEC | mixed |

Every EVM chain shares one key and the same address, the way MetaMask does. Stablecoins count as $1; other coins are
priced when the order is made (Coinbase → CoinGecko → Binance) and the rate is locked into the order.

Stablecoin contracts were checked on-chain on 2026-12-09 (symbol, decimals, supply) **and** against the issuer's own
list (Circle, Tether, USDT0). Contracts that appear on no issuer list were left out: USDT on Linea, ZKsync and Scroll,
USDC on Scroll, Mantle and Gnosis, and the legacy bridged USDT on Optimism and Mantle (USDT0 is offered there
instead). BNB Chain's USDT and USDC are Binance-issued (Binance-Peg), as in most exchanges' BEP20 withdrawals.

Adding another EVM chain is a `spec/chains.json` entry only; see [spec/SPEC.md](spec/SPEC.md#adding-a-chain).

### Not supported, and why

| chain | why |
|---|---|
| Monero, Zcash shielded | detecting payments needs the private view key and block scanning (or handing the view key to a third-party server) |
| Sui, Aptos, NEAR, Polkadot/Kusama Asset Hub | ed25519/sr25519 keys with no usable public child derivation in wallets and no memo that wallets let payers fill in, so orders can't be told apart; Asset Hub also rejects transfers below the existential deposit to new accounts |
| Bitcoin Lightning | invoices need a running node or an LSP account |
| Injective, Evmos and other coin-type-60 Cosmos chains | different key scheme; possible later via the EVM address, not in the cosmos family |

## How it runs without a server

- **Python / Node.js**: `gateway.start()` (a background thread / timer) or `await gateway.run()` (asyncio task)
  inside your app. `check_due()` / `checkDue()` runs one pass for cron or serverless.
- **PHP**: the checkout page polls your own status endpoint, which calls `checkOrder($id)` (throttled to once per
  10 s per order); `* * * * * php vendor/bin/walletgate-check walletgate.php` (or the Laravel scheduler, or WP-Cron) checks
  the rest.
- Payment events (`on_detected`, `on_partial`, `on_paid`, `on_expired`, `on_review`) are plain callbacks in your
  process, not webhooks. `on_paid` fires once per order even with several watchers at once: every status change is
  an atomic compare-and-set in the store.
- Stores: SQLite (default), MySQL/MariaDB, PostgreSQL, MongoDB (Python/Node.js) and in-memory for tests.

## Security model

- The server holds account **public** keys and your addresses only. A leak reveals your addresses and balances, but
  nobody can spend. Keep the `.env` private anyway.
- Private keys and recovery phrases are refused with a clear error.
- Each library runs a self-test against `spec/vectors.json` at start-up and refuses to run if any address disagrees.
- Before handing out an address, walletgate reads the chain and skips addresses that already hold that coin (old
  payments to an everyday wallet won't mark a new order paid). If the chain can't be read, the order is refused.
- Fake tokens can't pay an order: contracts, mints and jetton masters are matched exactly, never by symbol. TON USDT is
  read from your own canonical jetton wallet only after its code hash matches the official master's.
- Every user-supplied value (coin, amount, order id, customer id) is validated.

## Getting the money

- TON: payments land in your wallet.
- BTC / LTC: restore the same words in Sparrow/Electrum (BIP39, same address type) and raise the **gap limit** to a few
  hundred, because unpaid orders leave unused addresses.
- EVM chains and TRON: `walletgate-tools sweep <chain>` collects paid orders into your main address (index 0); dry run
  unless `--go`. Keep a little gas coin on the main address. L2 sweeps cost cents (the tool adds the L1 data fee on
  OP-stack chains and Scroll); Ethereum costs dollars; **a TRON USDT sweep burns about 7–14 TRX per address**, so let
  small TRON payments add up or offer cheaper chains for small prices.

## Repository

```
spec/      SPEC.md, chains.json (single source of truth), vectors.json, sync.py, make_vectors.py, check_version.py
python/    pip package `walletgate` (no dependencies; pymongo/psycopg/pymysql optional)
node/      npm package `walletgate` (TypeScript, Node 18+, no native addons)
php/       Composer package `walletgate/walletgate` (PHP 8.1+, gmp or bcmath; composer.json is at the repo root)
widget/    dependency-free checkout widget with QR code
tools/     owner CLI `walletgate-tools` (setup, keys, sweep)
examples/  aiogram, FastAPI, Flask, Express, Next.js, plain PHP, Laravel, WooCommerce
docs/      SETUP.md, TROUBLESHOOTING.md, RELEASING.md, one page per framework
```

Tests:

```bash
python spec/sync.py --check
cd python && pip install pytest && pytest
cd node && npm install && npm test
php php/tests/run.php            # add --gmp or --bcmath to force a backend
WALLETGATE_LIVE=1 pytest python/tests/test_live.py   # reads the real chains, opt-in
```

## What is verified and what isn't

Verified:
- Address derivation for every BTC/LTC type, EVM and TRON matches bip_utils at indexes 0, 1, 7, 100 and 2³¹−1
  (and random seeds in CI), with the published BIP84/86 and MetaMask/TronLink vectors; TON address forms and the
  W5/V4 wallets of the test phrase match the expected strings.
- All three libraries pass the same 14 life-cycle scenarios for both order models, on-paid-once under concurrency
  (threads in Python, parallel watchers in Node.js, separate processes in PHP), the store contract, and mocked
  readers for every chain type (including TON spam, bounces and fake jettons).
- Live, read-only: every endpoint in `chains.json` answered a balance read for every coin, including the read at
  `latest − confirmations + 1`; every EVM endpoint returned the right chain id; every price source answered and
  agreed within 10%. A PHP checkout created live orders (Base USDC with the used-address scan, TON and TON USDT) and
  checked them against the chain.
- The widget's QR codes decode back to the exact text with zxing-cpp (all 8 masks, up to 700 bytes).

Not verified yet:
- No real payment has been received in tests. Matching is proven with recorded/mocked transactions; make a small
  real payment on each chain you enable before going live.
- `walletgate-tools sweep --go` needs real funds and has only been run as a dry run; the RPC calls it uses were checked
  read-only on live chains.
- MySQL, PostgreSQL and MongoDB stores run in CI only (service containers), not on a production database.
- The WooCommerce plugin and the Laravel example have not been run inside WordPress/Laravel yet.
- Tier 2 and tier 3 chains are not implemented.

## License

MIT, see [LICENSE](LICENSE).
