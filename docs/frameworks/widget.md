# Checkout widget

`widget/walletgate-widget.js` is a dependency-free script (about 15 KB) that shows the amount, network, address and memo
with copy buttons, a "required" warning for memos, a QR code, a countdown and live status by polling **your own**
status endpoint.

```html
<div id="pay"></div>
<script src="/walletgate-widget.js"></script>
<script>
  WalletgateWidget.mount("#pay", {
    order: initialOrderJson,
    statusUrl: "/api/orders/ORDER_ID",
    pollSeconds: 12,
    onChange: (order) => { if (order.status === "done") location.href = "/thanks"; },
  });
</script>
```

The status endpoint returns the order (as `get_order`/`check_order` give it) as JSON. Texts are in
`WalletgateWidget.text`; pass `text: {...}` to translate. `WalletgateWidget.qrSvg(text)` and `WalletgateWidget.qr(text)` are
exported if you want the QR alone. The QR encoder is tested by decoding its output with zxing-cpp.
