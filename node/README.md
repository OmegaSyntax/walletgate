# walletgate for Node.js

Self-custody crypto payments inside your bot or web app. No payment server, no provider, no custody:
each order gets an address from your own wallet's public key (or your wallet address plus a memo), and
walletgate reads the public blockchain to see when it is paid. Node 18+, no native addons.

```bash
npm install walletgate
```

```js
const { Gateway } = require("walletgate");

const gateway = Gateway.fromEnv();
gateway.onPaid(async (order) => {
  console.log("paid", order.id, order.ref);
});

const order = await gateway.createOrder({ usd: 4, coin: "usdttrc", ref: "user42:plan-month", customerId: "42" });
console.log(order.amount, order.symbol, "to", order.address, order.memo ?? "");

gateway.start();
```

Serverless (Vercel, Lambda): skip `start()` and call `await gateway.checkDue()` from a cron route.

Store: `WALLETGATE_STORE=sqlite:walletgate.db` (Node 22.13+ built-in SQLite, or install `better-sqlite3`),
`postgresql://…` (install `pg`), `mysql://…` (install `mysql2`), `mongodb://…` (install `mongodb`), or `memory:` for tests.

Full guide, chain list and the merchant setup steps: https://github.com/OmegaSyntax/walletgate

Payments on most chains land on a fresh address per order, not on the first address your wallet app shows. Read [Where is my money?](https://github.com/OmegaSyntax/walletgate/blob/main/docs/GETTING-PAID.md) before your first payment.
