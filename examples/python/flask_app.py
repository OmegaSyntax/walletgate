import json

from flask import Flask, abort, jsonify, redirect, request

from walletgate import Gateway, WalletgateError

gateway = Gateway.from_env()
app = Flask(__name__, static_folder="../../widget", static_url_path="/static")


@gateway.on_paid
def deliver(order):
    print("deliver", order["ref"], "for order", order["id"])


@app.get("/")
def shop():
    options = "".join(f'<option value="{c["id"]}">{c["symbol"]} on {chain["name"]}</option>'
                      for chain in gateway.list_chains() for c in chain["coins"])
    return f'<form method="post" action="/checkout"><select name="coin">{options}</select><button>Pay $4</button></form>'


@app.post("/checkout")
def checkout():
    try:
        order = gateway.create_order(usd=4, coin=request.form.get("coin", ""), ref="ebook-42")
    except WalletgateError as e:
        return str(e), 400
    return redirect(f"/pay/{order['id']}", code=303)


@app.get("/pay/<order_id>")
def pay(order_id):
    order = gateway.get_order(order_id) or abort(404)
    return f"""<!doctype html><meta name="viewport" content="width=device-width">
<div id="pay"></div><script src="/static/walletgate-widget.js"></script>
<script>WalletgateWidget.mount("#pay", {{order: {json.dumps(order)}, statusUrl: "/api/orders/{order_id}"}});</script>"""


@app.get("/api/orders/<order_id>")
def status(order_id):
    return jsonify(gateway.check_order(order_id) or abort(404))


if __name__ == "__main__":
    gateway.start()
    app.run(port=5000)
