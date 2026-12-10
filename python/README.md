# walletgate for Python

Self-custody crypto payments inside your bot or web app. No payment server, no provider, no custody:
each order gets an address from your own wallet's public key (or your wallet address plus a memo), and
walletgate reads the public blockchain to see when it is paid.

```bash
pip install walletgate
```

```python
from walletgate import Gateway

gateway = Gateway.from_env()

@gateway.on_paid
def deliver(order):
    print("paid", order["id"], order["ref"])

order = gateway.create_order(usd=4, coin="usdttrc", ref="user42:plan-month", customer_id="42")
print(order["amount"], order["symbol"], "to", order["address"], order["memo"] or "")

gateway.start()
```

Async apps: `await gateway.run()` as a task, and the `a*` methods (`await gateway.acreate_order(...)`).

Full guide, chain list and the merchant setup steps: https://github.com/OmegaSyntax/walletgate

Payments on most chains land on a fresh address per order, not on the first address your wallet app shows. Read [Where is my money?](https://github.com/OmegaSyntax/walletgate/blob/main/docs/GETTING-PAID.md) before your first payment.
