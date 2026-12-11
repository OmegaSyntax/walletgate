# Where is my money?

**Short answer:** if a customer paid and your wallet app shows nothing, the money is almost certainly safe. On most
chains every order gets its own address, and wallet apps only show your first address. Those order addresses belong
to your recovery phrase, exactly like your main address. This page shows how to see the money and how to move it.

## How a payment reaches you

walletgate has to know which customer paid. It does that in one of two ways:

| | how it works | chains | what your wallet app shows |
|---|---|---|---|
| **Main address + comment** | every customer pays your one address; the order is matched by a short comment (memo) or, on Solana, by a hidden reference key the wallet adds when the customer scans the QR | TON, Solana (USDC, USDT, SOL) | the payment, right away. Nothing to do. |
| **One address per order** | every order gets a fresh address made from your wallet's public key: #1, #2, #3, … (#0 is your main address) | TRON, BNB Chain, Polygon, Base, Arbitrum, Optimism, Ethereum, HyperEVM, Monad, Arc, Robinhood Chain and the other EVM chains, Bitcoin, Litecoin, Dogecoin, Bitcoin Cash, Zcash | nothing, until you look at that address or move the money to #0 |

```
your recovery phrase
 ├── #0  0x1a2b…9f01   main address: the one your wallet app shows
 ├── #1  0x7c3d…44e2   order of customer A
 ├── #2  0x5e8f…b7a3   order of customer B   <- a payment waits here
 └── #3  0x9d0a…1c6b   order of customer C   <- and here
```

**Why not one address with a comment everywhere?** USDT and USDC transfers on TRON, BNB Chain and the other EVM chains
have no comment field that wallets and exchanges let a customer fill in (TON and Solana do, which is why they pay your
main address). A fresh address per order is the only way to
know for sure who paid.

**Who can spend from order addresses?** Only you, with your recovery phrase. Your server only has the public key: it
can make addresses but can never move money.

## 1. Find the payment

- Every order has an `address` and an `explorer_url`. Open the explorer link: it shows the payment, the amount and the
  confirmations. The checkout widget shows the same link to the customer.
- Your app can list paid orders with their address number: `gateway.export_paid("bsc")` (Python),
  `await gateway.exportPaid("bsc")` (Node.js), `$gateway->exportPaid('bsc')` (PHP). `index` is the address number.

## 2. See it in your wallet app (optional)

- **MetaMask (all EVM chains):** walletgate makes the same addresses as MetaMask. In the wallet that holds the same
  recovery phrase, use **Add account**: Account 1 is #0, Account 2 is #1, Account 3 is #2, and so on. Switch
  MetaMask to the right network (BNB Chain, Polygon, …) to see the balance.
- **Bitcoin, Litecoin and Bitcoin Cash:** restore the same recovery phrase in Sparrow or Electrum (Bitcoin),
  Electrum-LTC (Litecoin) or Electron Cash (Bitcoin Cash), choosing BIP39 and the same address type as in setup. Raise the **gap limit** to a few hundred
  (Electrum: Console, `wallet.change_gap_limit(500)`; Sparrow: Settings > Gap limit), because unpaid orders leave
  unused addresses. All payments then show as one balance and you can spend them directly. No sweeping needed.
- **Any wallet, any chain:** import a single order address with its private key. On your own computer run
  `walletgate-tools keys evm 2` (or `tron`, `btc`, `ltc`, `doge`, `bch`, `zec`, and the address number). Dogecoin
  and Zcash keys are printed in the usual WIF format that wallets import. Then import that key in your
  wallet app (MetaMask: Add account > Import account; Trust Wallet, TronLink and most others: Add wallet > Import >
  Private key).

> A private key gives full control of that address. Never paste it into a website, a chat, a bot or your server.

## 3. Move it to your main address

Pick whichever suits you.

### A. The sweep command (best for many orders)

It runs on your own computer and asks for your recovery phrase. It collects every paid order of one chain into
your main address (#0).

1. Put a little of the chain's own coin on your **main address**. It pays the network fee for each transfer:

   | chain | coin for fees | enough to start | cost per order address |
   |---|---|---|---|
   | BNB Chain | BNB | 0.001 BNB | a fraction of a cent |
   | Polygon | POL | 1 POL | a fraction of a cent |
   | Base, Arbitrum, Optimism and the other L2s | ETH on that chain | 0.0005 ETH | a cent or less |
   | Ethereum | ETH | a few dollars of ETH | tens of cents to dollars |
   | HyperEVM, Monad | HYPE, MON | a few cents' worth | a fraction of a cent |
   | Robinhood Chain | ETH | 0.0005 ETH | a cent or less |
   | Arc | nothing: fees are paid in USDC from the order address itself | | a fraction of a cent |
   | TRON | TRX | 30 TRX | **about 7–14 TRX per USDT transfer** |

2. See what it would move (nothing is sent yet):

   ```
   pip install walletgate-tools
   walletgate-tools sweep bsc --store sqlite:///path/to/walletgate.db
   ```

   Use the same store URL as your app (`WALLETGATE_STORE`). If the database is on the server, save the output of
   `export_paid("bsc")` as a JSON file and use `--from paid.json` instead. Or list the address numbers yourself:
   `walletgate-tools sweep bsc --indexes 2 3`. Addresses with nothing on them are skipped. No database at hand? Use
   `walletgate-tools sweep bsc --scan`: it walks your addresses on the blockchain and stops after 50 unused in a row.

3. Check the list, then move it for real:

   ```
   walletgate-tools sweep bsc --store sqlite:///path/to/walletgate.db --go
   ```

For each paid order address it sends exactly the fee from #0, then moves the whole token balance to #0. Payments in
the chain's own coin (BNB, ETH, POL, TRX) pay their own fee, so they need no top-up. `--to ADDRESS` sends somewhere
other than #0, for example straight to an exchange deposit address.

### B. No BNB, ETH or TRX? Pay the fee in USDT

Some wallets can pay the network fee in USDT or USDC instead of the chain's own coin. Import the order address into
one of them (step 2, "any wallet"), then send the money to your main address:

| wallet | chains where the fee can be paid in stablecoins | name in the app |
|---|---|---|
| Trust Wallet | BNB Chain, Ethereum, Arbitrum, OP Mainnet, Base | FlexGas |
| MetaMask | Ethereum, BNB Chain, Arbitrum, Polygon, Linea, Base | network fee token picker ("gas included") |
| Bitget Wallet | Ethereum, BNB Chain, Base, Arbitrum, Polygon, Optimism, TRON | GetGas / pay gas with stablecoins |
| Binance Wallet | BNB Chain, Ethereum, TRON | pay network fee with USDT |
| TronLink | TRON | GasFree (fee taken in USDT from a separate GasFree address; can cost several USDT) |

These features, their fees and their chain lists change often. This table was checked in December 2026; look at the
wallet's own help page before you rely on it. The wallet usually adds a small charge on top of the network fee.

### C. Leave it where it is

Money on order addresses is as safe as on your main address. Moving a small payment on TRON or Ethereum can cost more
than it is worth, so it is fine to let payments add up and sweep once a month.

## Common questions

**My wallet shows 0, but the explorer shows the payment.**
It is on the order's own address. See it with step 2, move it with step 3.

**How do I know which order it belongs to?**
Each address belongs to exactly one order, so walletgate matches the payment by itself and your `on_paid` code runs.
`export_paid` (step 1) lists order id, address number and address together.

**Can walletgate or my server move the money?**
No. The server only has public keys. Only your recovery phrase can spend.

**I lost the order database.**
Nothing is lost on the chain. Sweep with `--indexes 1 2 3 …` up to the number of orders you had; empty addresses
are skipped.

**Can every payment land on my main address?**
Today on TON and Solana (main address + comment or reference). On Bitcoin, Litecoin and Bitcoin Cash it feels the same
once the gap limit is raised, because Electrum, Sparrow and Electron Cash show all your addresses as one balance. On TRON and the EVM chains, sweep the money
(3A), or pay the fee in USDT from a wallet that supports it (3B).
