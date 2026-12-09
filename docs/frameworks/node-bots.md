# grammY, Telegraf, discord.js (Node.js)

```js
const { Gateway } = require("walletgate");
const gateway = Gateway.fromEnv();
gateway.onPaid(async (order) => bot.api.sendMessage(Number(order.customer_id), "Paid, thank you!"));
gateway.start();

bot.callbackQuery(/^coin:(.+)$/, async (ctx) => {
  await ctx.answerCallbackQuery("Making your payment address...");
  const order = await gateway.createOrder({ usd: 4, coin: ctx.match[1], ref: "month", customerId: ctx.from.id });
  await ctx.editMessageText(`Send exactly ${order.amount} ${order.symbol} on ${order.chain_name}\nto ${order.address}` +
    (order.memo ? `\nComment (required): ${order.memo}` : ""));
});
```

`gateway.listChains()` gives the chains and their coins for a chain-first picker. Telegraf and discord.js work the
same way: answer the interaction first, then create the order.
