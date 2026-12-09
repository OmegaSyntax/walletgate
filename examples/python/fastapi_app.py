import asyncio
import json
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Form, HTTPException
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from walletgate import Gateway, WalletgateError

gateway = Gateway.from_env()


@gateway.on_paid
def deliver(order):
    print("deliver", order["ref"], "for order", order["id"])


@asynccontextmanager
async def lifespan(app):
    task = asyncio.create_task(gateway.run())
    yield
    task.cancel()


app = FastAPI(lifespan=lifespan)
app.mount("/static", StaticFiles(directory=Path(__file__).resolve().parent.parent.parent / "widget"), name="static")


@app.get("/", response_class=HTMLResponse)
def shop():
    options = "".join(f'<option value="{c["id"]}">{c["symbol"]} on {chain["name"]}</option>'
                      for chain in gateway.list_chains() for c in chain["coins"])
    return f'<form method="post" action="/checkout"><select name="coin">{options}</select><button>Pay $4</button></form>'


@app.post("/checkout")
async def checkout(coin: str = Form(...)):
    try:
        order = await gateway.acreate_order(usd=4, coin=coin, ref="ebook-42")
    except WalletgateError as e:
        raise HTTPException(400, str(e))
    return RedirectResponse(f"/pay/{order['id']}", status_code=303)


@app.get("/pay/{order_id}", response_class=HTMLResponse)
async def pay(order_id: str):
    order = await gateway.aget_order(order_id)
    if not order:
        raise HTTPException(404)
    return f"""<!doctype html><meta name="viewport" content="width=device-width">
<div id="pay"></div><script src="/static/walletgate-widget.js"></script>
<script>WalletgateWidget.mount("#pay", {{order: {json.dumps(order)}, statusUrl: "/api/orders/{order_id}"}});</script>"""


@app.get("/api/orders/{order_id}")
async def status(order_id: str):
    order = await gateway.acheck_order(order_id)
    if not order:
        raise HTTPException(404)
    return {k: order[k] for k in ("id", "status", "amount", "symbol", "chain_name", "address", "memo", "memo_kind", "payment_uri",
                                  "wallet_url", "explorer_url", "expires_at", "received", "received_amount", "remaining", "eta")}
