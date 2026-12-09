# aiogram (Telegram, Python)

Full example: [examples/python/aiogram_bot.py](../../examples/python/aiogram_bot.py).

- Build one `Gateway.from_env()` at start-up and run `asyncio.create_task(gateway.run())` next to `dp.start_polling`.
- In button handlers, answer the callback first (`await query.answer("Making your payment address...")`), then
  `order = await gateway.acreate_order(usd=..., coin=..., ref=..., customer_id=query.from_user.id)`.
- Handlers can be `async def`; they run on the bot's event loop: `@gateway.on_paid async def deliver(order): ...`.
- Show `order["amount"]`, `order["symbol"]`, `order["chain_name"]`, `order["address"]` and, when `order["memo"]` is set,
  the memo as required. Use `<code>` so users can tap to copy.
- Don't call `gateway.acheck_order()` from inside an event handler.
