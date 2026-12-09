const express = require("express");
const path = require("node:path");
const { Gateway, WalletgateError } = require("walletgate");

const gateway = Gateway.fromEnv();
gateway.onPaid(async (order) => {
  console.log("deliver", order.ref, "for order", order.id);
});

const app = express();
app.use(express.urlencoded({ extended: false }));
app.use("/static", express.static(path.join(__dirname, "..", "..", "widget")));

app.get("/", (req, res) => {
  const options = gateway.listChains().flatMap((chain) => chain.coins.map((c) => `<option value="${c.id}">${c.symbol} on ${chain.name}</option>`));
  res.send(`<form method="post" action="/checkout"><select name="coin">${options.join("")}</select><button>Pay $4</button></form>`);
});

app.post("/checkout", async (req, res) => {
  try {
    const order = await gateway.createOrder({ usd: 4, coin: String(req.body.coin ?? ""), ref: "ebook-42" });
    res.redirect(303, `/pay/${order.id}`);
  } catch (e) {
    if (e instanceof WalletgateError) return res.status(400).send(e.message);
    throw e;
  }
});

app.get("/pay/:id", async (req, res) => {
  const order = await gateway.getOrder(req.params.id);
  if (!order) return res.sendStatus(404);
  res.send(`<!doctype html><meta name="viewport" content="width=device-width">
<div id="pay"></div><script src="/static/walletgate-widget.js"></script>
<script>WalletgateWidget.mount("#pay", {order: ${JSON.stringify(order)}, statusUrl: "/api/orders/${order.id}"});</script>`);
});

app.get("/api/orders/:id", async (req, res) => {
  const order = await gateway.checkOrder(req.params.id);
  if (!order) return res.sendStatus(404);
  res.json(order);
});

gateway.start();
app.listen(3000, () => console.log("http://localhost:3000"));
