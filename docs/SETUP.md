# Merchant setup guide

This guide is for the owner of a shop, site or bot. You don't need to know how walletgate works inside. Follow the steps
in order; every command can be copied as it is.

How it works in one paragraph: the customer picks a coin and gets **an address from your own wallet** (or your
wallet address plus a short memo) and the exact amount. Your app reads the public blockchain, and once the payment has
enough confirmations it tells your code, which delivers the order. The money goes to addresses of your own wallet
(see [Where is my money?](GETTING-PAID.md)). Your server only ever holds *public* keys: it can make addresses but can
never spend.

## 1. What you need

- **A wallet app with a 12- or 24-word recovery phrase.** Good choices per chain:
  - most chains in one app: Trust Wallet or Exodus
  - EVM chains (BNB Chain, Polygon, Base, Arbitrum, Optimism, Avalanche, Ethereum, …): MetaMask or Rabby
  - TRON: TronLink
  - Bitcoin: Sparrow or Electrum
  - Litecoin: Electrum-LTC
  - TON: Tonkeeper or MyTonWallet

  A new wallet just for the shop is best. An everyday wallet works too: walletgate never hands out an address that has
  already received money.
- **A computer you trust** for the one-time setup (your own computer, not the server).
- **Python 3.10 or newer** on that computer, for the owner tool:
  - Windows: install from python.org and tick "Add python.exe to PATH".
  - macOS: `brew install python` or the python.org installer.
  - Linux: usually installed; otherwise `sudo apt install python3 python3-pip`.
- **Your bot's or site's code**, in Python, Node.js or PHP (including WordPress/WooCommerce).

Never put the recovery words on the server, in a chat, or in a file. walletgate refuses them anyway.

## 2. Choose your chains

| chain | coins | fee for the customer | confirmed in | money lands | advice |
|---|---|---|---|---|---|
| TRON (TRC20) | USDT, TRX | ~$1–2 (exchanges) | ~1 min | order address, sweep later | the most common way to send USDT; sweeping costs TRX (see step 9) |
| BNB Smart Chain | USDT, USDC, BNB | cents | ~1 min | order address, sweep later | cheap, popular on Binance |
| Polygon | USDT, USDC, POL | cents | ~2 min | order address, sweep later | cheap |
| Base | USDC, ETH | cents | ~1 min | order address, sweep later | cheap, popular on Coinbase |
| Arbitrum, Optimism | USDC, USDT, ETH | cents | ~1 min | order address, sweep later | cheap |
| Avalanche, Sonic, Celo, Linea, ZKsync, Scroll, Mantle, Unichain, World Chain, Gnosis | USDC / USDT / native | cents | <1 min | order address, sweep later | turn on only if your customers ask |
| Ethereum (ERC20) | USDT, USDC, ETH | dollars | ~3 min | order address, sweep later | expensive for small amounts |
| HyperEVM, Monad | USDC, USDT0, HYPE / MON | cents | <1 min | order address, sweep later | for Hyperliquid and Monad users |
| Arc | USDC | cents (paid in USDC) | <1 min | order address, sweep later | Circle's chain; fees are paid in USDC itself |
| Robinhood Chain | ETH | cents | ~1 min | order address, sweep later | ETH only for now |
| Solana | USDC, USDT, SOL | under a cent | ~30 s | your wallet directly | Phantom and Solflare pay by scanning the QR; see step 3 |
| Dogecoin | DOGE | cents | ~2 min | order address (export keys) | |
| Bitcoin Cash | BCH | under a cent | 10–20 min | your wallet (restore the words in Electron Cash) | |
| Zcash (transparent) | ZEC | cents | ~3 min | order address (export keys) | transparent `t1` addresses only, one free data source |
| Litecoin | LTC | cents | ~5 min | your wallet (restore the words) | cheap and simple |
| Bitcoin | BTC | dollars | 10–30 min | your wallet (restore the words) | slow and costly for small amounts |
| TON | TON, USDT | cents | ~1 min | your wallet directly | needs a memo, see step 3 |

For small amounts offer TRON, BNB Chain, Solana, Polygon, Base, Arbitrum or TON. A chain is only offered when its key or
address is set, and you can choose the order customers see (step 6).

## 3. Prepare tag-chain wallets once

Only for the chains you enable that use one address plus a memo:

- **TON**: nothing to prepare. Use your own wallet address (Tonkeeper, MyTonWallet), **never** an exchange deposit
  address. TON USDT arrives in the same wallet.
- **Solana**: use your own wallet address (Phantom, Solflare, Trust Wallet), **never** an exchange deposit address.
  Keep a little SOL in it, and receive a small amount of USDC and USDT once, so the token accounts exist (wallets
  create them when paying by QR, but some exchanges refuse to send to an address that has none). The public Solana
  servers allow few requests: for real traffic get a free RPC key (Helius, QuickNode, Alchemy…) and set
  `WALLETGATE_SOLANA_API=https://…your key…`.

XRP, Stellar, Algorand and Hedera need account activation and token opt-ins. They are planned for a later release,
and this section will cover them.

## 4. Run the owner tool on your own computer

Install it once:

```bash
pip install walletgate-tools
```

(On macOS/Linux use `pip3` if `pip` is not found. From a clone of this repository: `pip install -r tools/requirements.txt`
then run `python tools/walletgate_tools/cli.py setup`.)

Then run:

```bash
walletgate-tools setup
```

1. It asks for your recovery phrase (typing is hidden) and the passphrase if your wallet has one (most don't: just
   press Enter). To avoid typing it every time, save the words in a text file and run
   `walletgate-tools setup --seed-file words.txt` (any layout works: one line, one word per line, numbered, or with
   commas; add a line `passphrase: …` if you have one). **Delete that file afterwards**: anyone who reads it owns
   your wallet.
2. It finds the rest by itself. It checks the blockchains to see which Bitcoin and Litecoin address type (Native
   SegWit `bc1q…`/`ltc1q…`, Taproot `bc1p…`/`ltc1p…`, Nested SegWit `3…`/`M…`, Legacy `1…`/`L…`) and which TON wallet (W5 or V4) your words
   have already used, and picks that one. If a coin has no payments yet, the blockchain can't tell, so it shows that
   coin's addresses and you type the number of the one your app shows (or paste your app's address). EVM
   chains, TRON, Dogecoin, Bitcoin Cash, Zcash and Solana have one standard address each, so there is nothing to
   pick. Every EVM chain uses the same key and the same address as MetaMask/Trust Wallet account 1.
3. **Compare the table it prints with your wallet app.** If one coin shows a different address in your app (a
   different address type, account or TON wallet), run `walletgate-tools setup --ask`. That version asks you
   instead: type the number of the address your app shows, or **paste the address** and the tool searches your
   wallet for it (other account numbers, both coin types Litecoin apps use, the Litewallet/BRD layout, and apps that
   move to a new address after every payment).
   - If it says "change address", you copied from a transaction, not from the Receive screen.
   - Litecoin `ltcmweb1…` addresses are private MWEB addresses that nobody can watch; paste the normal one.
   - Type `0` to skip a coin.

It ends by printing a block like this:

```
WALLETGATE_BTC_KEY=p2wpkh:zpub6r…
WALLETGATE_LTC_KEY=p2wpkh:zpub6r…
WALLETGATE_DOGE_KEY=dgub8r…
WALLETGATE_BCH_KEY=xpub6B…
WALLETGATE_ZEC_KEY=xpub6C…
WALLETGATE_EVM_KEY=xpub6D…
WALLETGATE_TRON_KEY=xpub6D…
WALLETGATE_TON_ADDRESS=UQ…
WALLETGATE_SOLANA_ADDRESS=HAgk…
```

Leave out the lines of coins you don't want to take.

and a table with the **first address** of each coin. Keep that table: you'll compare it in step 8.

## 5. Install the library in your app

| your app | command |
|---|---|
| Python (aiogram, FastAPI, Flask, Django) | `pip install walletgate` |
| Node.js (grammY, Telegraf, discord.js, Express, Next.js) | `npm install walletgate` |
| PHP, Laravel | `composer require walletgate/walletgate` |
| shared hosting without Composer | upload the release zip `walletgate-php.zip` and `require 'walletgate/autoload.php';` |
| WordPress / WooCommerce | upload the release zip `walletgate-woocommerce.zip` as a plugin |

## 6. Configure

Paste the block from step 4 into your server's environment: a `.env` file, your host's "Environment variables" page,
`SetEnv` lines in `.htaccess`, or the plugin's settings page in WordPress. Then, all optional:

| setting | what it does | default |
|---|---|---|
| `WALLETGATE_STORE` | where orders live: `sqlite:///path/walletgate.db`, `mysql://user:pass@host/db`, `postgresql://user:pass@host/db`, `mongodb://host/db` | `sqlite:walletgate.db` in the working folder |
| `WALLETGATE_CHAINS` | which chains to offer and in what order, e.g. `tron bsc polygon base ton` | every chain with a key |
| `WALLETGATE_COINS` | only these coins, e.g. `usdttrc usdtbep usdcbase ton` | all coins on those chains |
| `WALLETGATE_ORDER_MINUTES` | time to pay | `120` |
| `WALLETGATE_TOLERANCE_PERCENT` | how much short still counts (exchange fees) | `1` |
| `WALLETGATE_TRONGRID_API_KEY`, `WALLETGATE_TONCENTER_API_KEY` | free keys from trongrid.io / toncenter.com if checks get rate-limited | none |
| `WALLETGATE_<CHAIN>_API` | your own node(s) instead of the public ones, space-separated, e.g. `WALLETGATE_BSC_API` | public endpoints |
| `WALLETGATE_<CHAIN>_CONFIRMATIONS` | blocks to wait, e.g. `WALLETGATE_BTC_CONFIRMATIONS=2` | per chain |

Keep the SQLite file outside your public web folder. Use MySQL, PostgreSQL or MongoDB when more than one server runs
your app, and on serverless platforms (Vercel, Lambda), which have no lasting disk.

## 7. Wire it in

Create an order when the customer taps "Pay" or checks out, show the amount, address, memo and QR (or drop in the
widget from `/widget`), deliver in the paid handler, and keep the watcher running.

**Python**

```python
from walletgate import Gateway

gateway = Gateway.from_env()

@gateway.on_paid
def deliver(order):
    activate_plan(order["customer_id"], order["ref"])

order = gateway.create_order(usd=4, coin="usdttrc", ref="plan-month", customer_id=user_id)
gateway.start()
```

For asyncio bots (aiogram), use `asyncio.create_task(gateway.run())` and `await gateway.acreate_order(...)`.

**Node.js**

```js
const { Gateway } = require("walletgate");
const gateway = Gateway.fromEnv();
gateway.onPaid(async (order) => activatePlan(order.customer_id, order.ref));
const order = await gateway.createOrder({ usd: 4, coin: "usdttrc", ref: "plan-month", customerId: userId });
gateway.start();
```

On Vercel or other serverless hosts, skip `start()` and call `gateway.checkDue()` from a cron route every minute.

**PHP** (shared hosting): a file `walletgate.php` that builds the gateway, registers `onPaid` and ends with
`return $gateway;` (see `examples/php/checkout`). The checkout page's status endpoint calls `$gateway->checkOrder($id)`,
and a cron job checks everything else. In cPanel > Cron Jobs, "Once per minute":

```
php /home/YOU/public_html/vendor/bin/walletgate-check /home/YOU/public_html/walletgate.php
```

Laravel: `Schedule::call(fn () => app(Gateway::class)->checkDue())->everyMinute();` in `routes/console.php`.
WordPress: the plugin uses WP-Cron; see `examples/php/wordpress` for a real cron line on quiet shops.

**Never block** a bot's button tap or a web request waiting for order creation: it can take a few seconds (price
lookup and the used-address check). Answer the tap or show "Preparing your payment…" first.

## 8. Check before going live

1. Run the self-check: `gateway.self_check()` (Python), `gateway.selfCheck()` (Node.js/PHP), or open the plugin's
   settings page in WordPress. Each address it lists **must be the first address of that coin in your wallet app**,
   the same as the table from step 4. If setup said your app had moved on to a newer address, compare with the one
   your app showed first.
2. If one doesn't match, **don't take payments on that chain** until it does (wrong address type, wrong account, or a
   passphrase you forgot). Run setup again and paste the address from your app.
3. Make one small real payment on each chain you enable (for example $1 of USDT on TRON) and watch the order go
   `waiting → confirming → paid`. Then find that dollar with [Where is my money?](GETTING-PAID.md), so you know how
   to collect real payments later.

## 9. Getting the money

On every chain except TON, each order has its own address (wallet index 1, 2, 3, …; index 0 is your main address).
Your wallet app shows only the main address, so **a paid order does not show up in the app by itself**. The money is
safe: the order addresses belong to your recovery phrase.

- **TON and Solana**: nothing to do, payments land in your wallet.
- **Bitcoin, Litecoin and Bitcoin Cash**: restore the same words in Sparrow, Electrum or Electron Cash and raise the
  gap limit; all payments then show as one balance.
- **Dogecoin and Zcash**: export the key of a paid order address with `walletgate-tools keys doge 5` (or `zec`) and
  import it in your wallet.
- **EVM chains and TRON**: `walletgate-tools sweep <chain>` moves paid orders into your main address. It needs a little
  of the chain's own coin (BNB, POL, ETH, TRX) on the main address for fees; some wallets can pay the fee in USDT
  instead.

**[Where is my money?](GETTING-PAID.md)** explains each of these step by step, with the costs per chain and the
wallets that pay fees in USDT.

## 10. When it needs you

These payments go to **review** instead of completing by themselves:

- short payments still short when the time runs out,
- late payments in a non-stable coin (the price may have moved) or short late payments,
- payments seen but not confirmed within 2 days,
- payments whose delivery (your `on_paid` code) failed.

Your app gets an `on_review` event; list them with `gateway.reviews()`. `approve(id)` marks it approved and calls your
`on_paid` again to deliver; `reject(id)` closes it (refund the customer yourself if needed). Show these in your admin
page or send them to yourself in a message.

What to tell customers (the widget already says most of it):

- On TON, add the memo exactly. A payment without it reaches your wallet but can't be matched; the customer has to
  contact you.
- Exchanges deduct a withdrawal fee: the amount that **arrives** must be at least the price (1% short is accepted by
  default).
- Exchanges sometimes delay withdrawals. A full stablecoin payment that arrives late is still accepted for 3 days.

## 11. Security and backups

- The server holds only public keys and addresses. A leak can't steal money, but it lets anyone see your wallet's
  addresses and balances, so keep the `.env` private.
- Keep the recovery phrase offline. walletgate never asks for it on the server.
- Back up the store. It holds the address counter and the order history. If it's lost, new orders still skip used
  addresses (they are checked on-chain), but the record of paid orders is gone, and the sweep tool needs `--indexes`.

## 12. Troubleshooting

See [TROUBLESHOOTING.md](TROUBLESHOOTING.md): addresses that don't match the app, "can't check the chain, order
refused", TronGrid 429 errors, payments sent to an exchange deposit address or without a memo, and WordPress cron
not running.
