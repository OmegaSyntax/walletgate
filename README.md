# walletgate

Accept crypto payments in your bot or website, paid into **your own wallet**. No payment company, no sign-up, no
server to run. Libraries for **Python**, **Node.js** and **PHP**. MIT licensed.

- Your server only gets your wallet's **public** key. It can make payment addresses but can never spend.
- walletgate reads the public blockchain and calls your code when an order is paid.
- 28 chains: USDT and USDC on TRON, BNB Chain, Solana, Polygon, Base, Arbitrum, Ethereum, HyperEVM, Monad, Arc and
  more, plus Bitcoin, Litecoin, Dogecoin, Bitcoin Cash, Zcash and TON.

**Live demo: [walletgate-demo.pages.dev](https://walletgate-demo.pages.dev)**, a small shop running walletgate on
Cloudflare Pages ([source](examples/cloudflare-demo)).

> **Read [Where is my money?](docs/GETTING-PAID.md) before your first payment.** On most chains each order gets its own
> address from your wallet, so a payment does not show up on the first address of your wallet app until you move it.

## Quick start

**1. Get your public keys.** On your own computer, never the server (needs Python 3.10+):

```
pip install walletgate-tools
walletgate-tools setup
```

Type your wallet's recovery phrase when it asks. It prints lines like `WALLETGATE_EVM_KEY=xpub…`. These are public
keys: put them in your server's environment (`.env`).

**2. Install the library** in your app:

```
pip install walletgate                    # Python
npm install walletgate                    # Node.js
composer require walletgate/walletgate    # PHP
```

**3. Create an order and deliver when it is paid:**

```python
from walletgate import Gateway

gateway = Gateway.from_env()

@gateway.on_paid
def deliver(order):
    print("paid:", order["ref"])

order = gateway.create_order(usd=5, coin="usdttrc", ref="user42")
print("Send", order["amount"], order["symbol"], "to", order["address"])

gateway.start()
```

<details>
<summary>Node.js</summary>

```js
const { Gateway } = require("walletgate");

const gateway = Gateway.fromEnv();
gateway.onPaid(async (order) => console.log("paid:", order.ref));

const order = await gateway.createOrder({ usd: 5, coin: "usdttrc", ref: "user42" });
console.log("Send", order.amount, order.symbol, "to", order.address);

gateway.start();
```

</details>

<details>
<summary>PHP</summary>

```php
$gateway = Walletgate\Gateway::fromEnv();
$gateway->onPaid(fn (array $order) => deliver($order['ref']));

$order = $gateway->createOrder(usd: 5, coin: 'usdttrc', ref: 'user42');
echo "Send {$order['amount']} {$order['symbol']} to {$order['address']}";
```

PHP has no background process: your payment page calls `$gateway->checkOrder($id)`, and a cron job runs
`php vendor/bin/walletgate-check walletgate.php` every minute.

</details>

**4. Test with $1.** Run `gateway.self_check()`: every address it shows must be the first address of that coin in your
wallet app. Then pay $1 to a test order and find the money with [Where is my money?](docs/GETTING-PAID.md).

Next: the step-by-step guide for shop and bot owners, **[docs/SETUP.md](docs/SETUP.md)**, and ready-made examples for
[aiogram](docs/frameworks/aiogram.md), [FastAPI](docs/frameworks/fastapi.md), [Flask](docs/frameworks/flask.md),
[Express](docs/frameworks/express.md), [Next.js](docs/frameworks/nextjs.md), [plain PHP](docs/frameworks/php.md),
[Laravel](docs/frameworks/laravel.md), [WordPress / WooCommerce](docs/frameworks/wordpress.md),
[Cloudflare Pages](examples/cloudflare-demo) and the [checkout widget](docs/frameworks/widget.md).

## Where the money lands

| chains | where the money lands | what you do |
|---|---|---|
| TON, Solana | your main address (the order is matched by a comment or a hidden reference) | nothing |
| Bitcoin, Litecoin, Bitcoin Cash | a fresh address per order | restore your phrase in Electrum, Sparrow or Electron Cash and raise the gap limit: everything shows as one balance |
| Dogecoin, Zcash | a fresh address per order | export the order's key with `walletgate-tools keys` and import it in your wallet |
| TRON, BNB Chain and the other EVM chains | a fresh address per order | move it to your main address with `walletgate-tools sweep`, or with a wallet that pays fees in USDT |

All of it is explained step by step in **[Where is my money?](docs/GETTING-PAID.md)**.

## Chains

| chain | coins | customers pay to |
|---|---|---|
| TRON | USDT, TRX | an address per order |
| BNB Smart Chain | USDT, USDC, BNB | an address per order |
| Polygon | USDT (USDT0), USDC, POL | an address per order |
| Base | USDC, ETH | an address per order |
| Arbitrum One | USDC, USDT (USDT0), ETH | an address per order |
| OP Mainnet | USDC, USDT (USDT0), ETH | an address per order |
| Ethereum | USDT, USDC, ETH | an address per order |
| HyperEVM (Hyperliquid) | USDC, USDT (USDT0), HYPE | an address per order |
| Monad | USDC, USDT (USDT0), MON | an address per order |
| Arc | USDC | an address per order |
| Robinhood Chain | ETH | an address per order |
| Avalanche, Sonic, Celo, Linea, ZKsync Era, Scroll, Mantle, Unichain, World Chain, Gnosis | USDC / USDT / native coin | an address per order |
| Solana | USDC, USDT, SOL | your address + a hidden reference (Solana Pay) or a memo |
| Bitcoin | BTC (native SegWit, Taproot, nested SegWit, legacy) | an address per order |
| Litecoin | LTC (native SegWit, Taproot, nested SegWit, legacy) | an address per order |
| Dogecoin | DOGE | an address per order |
| Bitcoin Cash | BCH | an address per order |
| Zcash (transparent `t1` addresses) | ZEC | an address per order |
| TON | TON, USDT | your address + comment |

Planned: XRP Ledger, Stellar, Algorand, Cosmos Hub, Noble, Dash, Hedera, Cardano and Kaspa.

<details>
<summary>Coins per chain, contracts, and chains that are not supported</summary>

| chain | coins |
|---|---|
| Avalanche C-Chain | USDC, USDT, AVAX |
| Sonic | USDC, S |
| Celo | USDC, USDT, CELO |
| Linea | USDC, ETH |
| ZKsync Era | USDC, ETH |
| Scroll | ETH |
| Mantle | USDT (USDT0), MNT |
| Unichain | USDC, USDT (USDT0), ETH |
| World Chain | USDC, ETH |
| Gnosis | xDAI |

Every EVM chain shares one key and the same address, the way MetaMask does. Stablecoins count as $1; other coins are
priced when the order is made (Coinbase → CoinGecko → Binance) and the rate is locked into the order.

Stablecoin contracts were checked on-chain on 2026-12-09 and 2026-12-10 (symbol, decimals, supply; Solana mints: owner
program and decimals) **and** against the issuer's own list (Circle, Tether, USDT0). On Arc, USDC is also the gas
coin. Robinhood Chain has no Circle or Tether stablecoin yet, so it takes ETH only. Contracts that appear on no issuer list were left out: USDT on Linea, ZKsync and Scroll,
USDC on Scroll, Mantle and Gnosis, and the legacy bridged USDT on Optimism and Mantle (USDT0 is offered there
instead). BNB Chain's USDT and USDC are Binance-issued (Binance-Peg), as in most exchanges' BEP20 withdrawals.

Adding another EVM chain is a `spec/chains.json` entry only; see [spec/SPEC.md](spec/SPEC.md#adding-a-chain).

Data sources for the newer non-EVM chains: Solana uses public RPCs that rate-limit (set `WALLETGATE_SOLANA_API` to your
own RPC, for example a free Helius or QuickNode key, for real traffic); Dogecoin and Bitcoin Cash use Bitcore,
BlockCypher, dogechain.info, Haskoin and 3xpl; Zcash has a single free source, 3xpl's sandbox API, so set
`WALLETGATE_ZEC_API` if you rely on it.

Not supported, and why:

| chain | why |
|---|---|
| Monero, Zcash shielded | detecting payments needs the private view key and block scanning (or handing the view key to a third-party server) |
| Sui, Aptos, NEAR, Polkadot/Kusama Asset Hub | ed25519/sr25519 keys with no usable public child derivation in wallets and no memo that wallets let payers fill in, so orders can't be told apart; Asset Hub also rejects transfers below the existential deposit to new accounts |
| Bitcoin Lightning | invoices need a running node or an LSP account |
| Injective, Evmos and other coin-type-60 Cosmos chains | different key scheme; possible later via the EVM address, not in the cosmos family |

</details>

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

## Repository

```
spec/      SPEC.md, chains.json (single source of truth), vectors.json, sync.py, make_vectors.py, check_version.py
python/    pip package `walletgate` (no dependencies; pymongo/psycopg/pymysql optional)
node/      npm package `walletgate` (TypeScript, Node 18+, no native addons)
php/       Composer package `walletgate/walletgate` (PHP 8.1+, gmp or bcmath; composer.json is at the repo root)
widget/    dependency-free checkout widget with QR code
tools/     owner CLI `walletgate-tools` (setup, keys, sweep)
examples/  aiogram, FastAPI, Flask, Express, Next.js, Cloudflare Pages, plain PHP, Laravel, WooCommerce
docs/      SETUP.md, GETTING-PAID.md, TROUBLESHOOTING.md, RELEASING.md, one page per framework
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
- The chains added in 0.2 (HyperEVM, Monad, Arc, Robinhood Chain, Solana, Dogecoin, Bitcoin Cash, Zcash) were checked
  live and read-only: chain ids, contracts, balance reads on every endpoint, Solana token-account derivation against
  real accounts, and Solana amounts against real USDC transfers. None has received a real order payment yet.
- No real payment has been received in tests. Matching is proven with recorded/mocked transactions; make a small
  real payment on each chain you enable before going live.
- `walletgate-tools sweep --go` needs real funds and has only been run as a dry run; the RPC calls it uses were checked
  read-only on live chains.
- MySQL, PostgreSQL and MongoDB stores run in CI only (service containers), not on a production database.
- The WooCommerce plugin and the Laravel example have not been run inside WordPress/Laravel yet.
- Tier 2 and tier 3 chains are not implemented.

## License

MIT, see [LICENSE](LICENSE).
