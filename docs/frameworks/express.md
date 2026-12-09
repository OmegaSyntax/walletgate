# Express / Fastify

Full example: [examples/node/express.js](../../examples/node/express.js).

- `gateway.start()` once at boot; routes call `await gateway.createOrder({...})` and `await gateway.checkOrder(id)`.
- The status route returns the order JSON for the widget (`WalletgateWidget.mount("#pay", { statusUrl })`).
- Fastify: the same calls inside `async` route handlers.
