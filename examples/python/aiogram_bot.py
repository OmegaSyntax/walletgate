import asyncio
import html
import os

from aiogram import Bot, Dispatcher, F
from aiogram.filters import Command
from aiogram.types import CallbackQuery, InlineKeyboardButton, InlineKeyboardMarkup, Message

from walletgate import Gateway, WalletgateError

PLAN_USD = 4
bot = Bot(os.environ["BOT_TOKEN"])
dp = Dispatcher()
gateway = Gateway.from_env()


def order_text(order):
    lines = [
        f"<b>Send exactly:</b> <code>{order['amount']}</code> {order['symbol']}",
        f"<b>Network:</b> {html.escape(order['chain_name'])}",
        f"<b>To:</b> <code>{order['address']}</code>",
    ]
    if order["memo"]:
        lines.append(f"<b>Comment / memo (required):</b> <code>{order['memo']}</code>")
        lines.append("Add this comment, or the payment can't be matched to your order.")
    lines.append("Paying from an exchange? The amount that arrives must be at least the amount above.")
    lines.append("I check the blockchain by myself and message you when it's paid.")
    return "\n".join(lines)


@dp.message(Command("buy"))
async def buy(message: Message):
    rows = [[InlineKeyboardButton(text=chain["name"], callback_data=f"chain:{chain['chain']}")] for chain in gateway.list_chains()]
    await message.answer(f"Monthly plan: ${PLAN_USD}. Choose the network you'll pay on:", reply_markup=InlineKeyboardMarkup(inline_keyboard=rows))


@dp.callback_query(F.data.startswith("chain:"))
async def pick_coin(query: CallbackQuery):
    chain = next((c for c in gateway.list_chains() if c["chain"] == query.data[6:]), None)
    if not chain:
        return await query.answer("Not available any more.", show_alert=True)
    rows = [[InlineKeyboardButton(text=coin["symbol"], callback_data=f"coin:{coin['id']}")] for coin in chain["coins"]]
    await query.message.edit_text(f"Which coin will you send on {chain['name']}?", reply_markup=InlineKeyboardMarkup(inline_keyboard=rows))
    await query.answer()


@dp.callback_query(F.data.startswith("coin:"))
async def start_order(query: CallbackQuery):
    await query.answer("Making your payment address...")
    try:
        order = await gateway.acreate_order(usd=PLAN_USD, coin=query.data[5:], ref=f"month:{query.from_user.id}",
                                            customer_id=query.from_user.id)
    except WalletgateError as e:
        return await query.message.edit_text(f"Couldn't start the payment: {html.escape(str(e))}")
    await query.message.edit_text(order_text(order), parse_mode="HTML")


@gateway.on_detected
async def detected(order):
    await bot.send_message(int(order["customer_id"]), "Payment found! Waiting for blockchain confirmations.")


@gateway.on_paid
async def deliver(order):
    await bot.send_message(int(order["customer_id"]), "Payment confirmed, your plan is active. Thank you!")


@gateway.on_review
async def review(order):
    owner = os.environ.get("OWNER_ID")
    if owner:
        await bot.send_message(int(owner), f"Crypto order {order['id']} needs a check: {order['review_reason']}")


async def main():
    asyncio.create_task(gateway.run())
    await dp.start_polling(bot)


if __name__ == "__main__":
    asyncio.run(main())
