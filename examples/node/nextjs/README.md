# Next.js (App Router) example

- `lib/selfpay.ts` builds one gateway from the `SELFPAY_*` environment variables.
- `POST /api/pay` with `{"coin": "usdcbase"}` creates an order; `GET /api/pay` lists the chains and coins.
- `GET /api/pay/<id>` is the status endpoint the checkout widget polls (it also runs a throttled check).
- `GET /api/cron/selfpay` runs one watch pass. `vercel.json` calls it every minute (Vercel Pro; on Hobby, cron runs
  once a day, so rely on the widget's polling and add an external pinger such as a free uptime monitor).

Serverless platforms have no lasting disk, so set `SELFPAY_STORE` to PostgreSQL (`npm install pg`) or MongoDB
(`npm install mongodb`), not SQLite. Set `CRON_SECRET` so only Vercel's cron can call the watch route.

Show the order with the widget on your page:

```html
<div id="pay"></div>
<script src="/selfpay-widget.js"></script>
<script>SelfpayWidget.mount("#pay", { statusUrl: "/api/pay/" + orderId });</script>
```
