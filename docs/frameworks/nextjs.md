# Next.js (Vercel)

Full example: [examples/node/nextjs](../../examples/node/nextjs).

Serverless functions can't keep a loop running, so there is no `start()`: a cron route calls `gateway.checkDue()`
every minute (`vercel.json`), and the status route the widget polls runs `checkOrder(id)`. Use PostgreSQL
(`npm install pg`) or MongoDB (`npm install mongodb`) for `WALLETGATE_STORE`, and `export const runtime = "nodejs"`
in every route that uses walletgate.
