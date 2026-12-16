# Checkout widget

`widget/walletgate-widget.js` is a dependency-free script (about 23 KB, 8 KB gzipped) that shows the amount, network, address and memo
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

## A coin logo in the QR code

```js
WalletgateWidget.mount("#pay", {
  order: initialOrderJson,
  statusUrl: "/api/orders/ORDER_ID",
  qrLogo: (order) => "/logos/" + order.symbol.toLowerCase() + ".svg", // or a fixed URL
  qrColor: ["#72471c", "#9d601c"],                                     // optional: one colour or a gradient, keep it dark
  qrEyeColor: "#643f1c", qrBackground: "#fff9f1",                    // optional
});
```

With `qrLogo` the code switches to error correction level H (it can lose 30% and still scan), leaves a blank square of
about 24% in the middle for the logo on a round plate (pass `qrLogoShape: "square"` for a square logo, which then gets a
rounded-square gap it fills exactly), and draws rounded dots and corner eyes. Pass `qrStyle: "square"`
to keep square modules, or `qrStyle: "rounded"` for the rounded look without a logo. Without these options the QR code
is exactly as before. The same is available as `WalletgateWidget.qrSvg(text, px, { logo, logoShape, style, color,
eyeColor, background })`. Keep the dots and eyes dark, about 4.5:1 contrast or more against a light background, or some phone
cameras will not read the code.

Under the QR code a **Payment link / Address only** switch appears whenever the order's `payment_uri` is more than the
bare address. The payment link (EIP-681 on EVM chains, BIP 21 on Bitcoin-like chains, Solana Pay, TON transfer links)
lets wallets that read it fill in the network, coin and amount by themselves; "Address only" works in every wallet and
exchange app, where the customer picks the network and types the amount (and memo) in. Many apps refuse EIP-681
(`ethereum:`) and Solana Pay (`solana:`) links as "not supported", so those orders start on the address; Bitcoin-like
and TON links are widely read and start on the link. Pass `qrMode: "link"` or `qrMode: "address"` to choose the start
for every order. The labels are `text.qrLink`,
`text.qrAddress` and the hints `text.qrLinkHint`, `text.qrAddressHint` and `text.qrAddressMemoHint`.

Rows carry class names (`sp-amount`, `sp-address`, `sp-memo`, `sp-qr`, `sp-timer`, `sp-status`, ...) and the card
carries the order status (`sp-waiting`, `sp-paid`, ...), so you can restyle or reorder them with CSS.
