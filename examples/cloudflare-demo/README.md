# walletgate demo shop on Cloudflare Pages

Live: **https://walletgate-demo.pages.dev**

A small shop that runs the walletgate Node.js library inside a Cloudflare Pages Function, with orders stored in
Cloudflare D1. Visitors pick an item and a coin; the page shows the checkout widget and watches the blockchain until
the payment arrives. It needs no server of your own and fits Cloudflare's free plan.

```
src/worker.ts      the API: /api/config, POST /api/orders, GET /api/orders/<id>; D1 store adapter
src/fs-shim.ts     serves the bundled chains.json / vectors.json (Workers have no file system)
build.mjs          bundles src/worker.ts into public/_worker.js and copies the widget
public/            the shop page, its script and styles, and the chain / coin logos
```

## Deploy your own

You need Node.js 18+ and a Cloudflare account.

1. Install the build tools:

   ```
   npm install
   ```

2. Create a D1 database (Cloudflare dashboard: Storage & Databases > D1 > Create, or `npx wrangler d1 create
   walletgate-demo`). Copy `wrangler.example.toml` to `wrangler.toml` and put the database id in it. The tables are
   created on the first request.

3. Create the Pages project once:

   ```
   npx wrangler pages project create walletgate-demo --production-branch main
   ```

4. Put your **public** settings from `walletgate-tools setup` in a file named `.dev.vars` (one `NAME=value` per
   line, the same lines setup prints). It is ignored by git. Upload them as encrypted secrets:

   ```
   npx wrangler pages secret bulk .dev.vars --project-name walletgate-demo
   ```

   For real Solana traffic add `WALLETGATE_SOLANA_API=https://…` with your own RPC key.

5. Build and deploy:

   ```
   npm run deploy -- --project-name walletgate-demo --branch main
   ```

Run it locally on Cloudflare's runtime with `npm run dev` (it reads `.dev.vars` and keeps a local D1 copy).

## Things to know

- The address counter starts at **1,000,000**, so the demo never hands out an address that another app using the
  same keys (a bot, a shop) has used. Change `FIRST_INDEX` in `src/worker.ts` if you like.
- The demo has no per-visitor order limit: it creates orders without a `customerId`, so walletgate's limit of 10 orders
  per customer per day does not apply, and no IP address is stored, not even hashed. A real shop should pass its own
  customer id.
- There is no background watcher on Pages: the checkout page polls its order, and each poll checks the chain
  (at most once every 10 seconds per order). An order nobody watches is checked the next time someone opens it.
- The payments are real. Collect them like any other walletgate payment, see
  [Where is my money?](../../docs/GETTING-PAID.md).
- Network and coin logos belong to their projects (chain icons from DefiLlama at 128 px, coin icons from
  cryptocurrency-icons, CC0; TON, HYPE, MON, S, CELO and MNT coin icons made round from their CoinGecko and DefiLlama
  images). The heading font is Bricolage Grotesque (SIL Open Font License), served from
  `public/fonts` so the page makes no third-party requests.
- The checkout asks for the coin first and the network second, and each coin's QR code is drawn in that coin's colours
  with its logo in the middle (the widget's `qrLogo`, `qrColor`, `qrEyeColor` and `qrBackground` options; the colours
  are darkened in `app.js` until a phone camera reads them easily).
