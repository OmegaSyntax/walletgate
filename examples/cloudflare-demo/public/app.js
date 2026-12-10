(function () {
  var COIN_LOGOS = { USDT: "usdt", USDC: "usdc", BTC: "btc", ETH: "eth", LTC: "ltc", DOGE: "doge", BCH: "bch", ZEC: "zec",
    SOL: "sol", TRX: "trx", BNB: "bnb", AVAX: "avax", POL: "matic", xDAI: "dai" };
  var config = null;
  var product = null;
  var widget = null;

  function $(id) { return document.getElementById(id); }

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === "text") node.textContent = attrs[k];
      else if (k === "onclick") node.addEventListener("click", attrs[k]);
      else node.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) { if (c) node.appendChild(c); });
    return node;
  }

  function chainLogo(chain) { return "/logos/chains/" + chain + ".webp"; }
  function coinLogo(symbol, chain) { return COIN_LOGOS[symbol] ? "/logos/coins/" + COIN_LOGOS[symbol] + ".svg" : chainLogo(chain); }

  function showError(message) {
    $("error").textContent = message;
    $("error").hidden = !message;
  }

  function renderProducts() {
    var box = $("products");
    Object.keys(config.products).forEach(function (id) {
      var p = config.products[id];
      box.appendChild(el("div", { class: "product" }, [
        el("div", { class: "product-name", text: p.name }),
        el("div", { class: "product-text muted", text: p.text }),
        el("div", { class: "product-price", text: "$" + p.usd }),
        el("button", { type: "button", class: "buy", text: "Buy", onclick: function () { openCheckout(id); } }),
      ]));
    });
  }

  function renderNetworks() {
    var box = $("networks");
    config.chains.forEach(function (c) {
      box.appendChild(el("div", { class: "network", title: c.name }, [
        el("img", { src: chainLogo(c.chain), alt: "", width: "28", height: "28", loading: "lazy" }),
        el("span", { text: c.short === c.name ? c.name : c.name.replace(/ \(.*\)$/, "") }),
      ]));
    });
  }

  function renderChains(filter) {
    var box = $("chains");
    box.textContent = "";
    var q = (filter || "").trim().toLowerCase();
    config.chains.forEach(function (c) {
      var coins = c.coins.filter(function (coin) {
        return !q || c.name.toLowerCase().indexOf(q) >= 0 || coin.symbol.toLowerCase().indexOf(q) >= 0 || (coin.name || "").toLowerCase().indexOf(q) >= 0;
      });
      if (!coins.length) return;
      box.appendChild(el("div", { class: "chain" }, [
        el("div", { class: "chain-head" }, [
          el("img", { src: chainLogo(c.chain), alt: "", width: "28", height: "28" }),
          el("div", {}, [el("div", { class: "chain-name", text: c.name }), el("div", { class: "muted small", text: "about " + c.eta + (c.model === "B" ? " · pays the shop's own address + memo" : "") })]),
        ]),
        el("div", { class: "coins" }, coins.map(function (coin) {
          return el("button", { type: "button", class: "coin", onclick: function () { pay(c, coin); } }, [
            el("img", { src: coinLogo(coin.symbol, c.chain), alt: "", width: "22", height: "22" }),
            el("span", { text: coin.name && coin.name !== coin.symbol ? coin.symbol + " (" + coin.name + ")" : coin.symbol }),
          ]);
        })),
      ]));
    });
  }

  function openCheckout(id) {
    product = id;
    var p = config.products[id];
    $("checkout-title").textContent = p.name + " · $" + p.usd;
    $("shop").hidden = true;
    $("checkout").hidden = false;
    $("pick").hidden = false;
    $("paying").hidden = true;
    $("done").hidden = true;
    showError("");
    $("search").value = "";
    renderChains("");
    window.scrollTo(0, $("checkout").offsetTop - 16);
  }

  function closeCheckout() {
    if (widget && widget.stop) widget.stop();
    widget = null;
    $("checkout").hidden = true;
    $("shop").hidden = false;
    $("widget").textContent = "";
  }

  function pay(chain, coin) {
    showError("");
    $("pick").hidden = true;
    $("paying").hidden = false;
    $("pay-logo").src = coinLogo(coin.symbol, chain.chain);
    $("pay-title").textContent = coin.symbol + " on " + chain.name;
    $("pay-sub").textContent = "Creating your order...";
    $("widget").textContent = "";
    fetch("/api/orders", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ product: product, coin: coin.id }) })
      .then(function (r) { return r.json().then(function (body) { return { ok: r.ok, body: body }; }); })
      .then(function (res) {
        if (!res.ok) throw new Error(res.body.error || "could not create the order");
        var order = res.body;
        $("pay-sub").textContent = "Order " + order.id.slice(0, 8) + " · " +
          (order.memo ? "paid to the shop's own address + memo" : "its own address, #" + order.index + " of the shop's wallet");
        widget = WalletgateWidget.mount("#widget", {
          order: order,
          statusUrl: "/api/orders/" + order.id,
          pollSeconds: 12,
          onChange: function (o) {
            if (o.status === "done" || o.status === "paid" || o.status === "approved") $("done").hidden = false;
          },
        });
      })
      .catch(function (e) {
        $("pick").hidden = false;
        $("paying").hidden = true;
        showError(e.message);
      });
  }

  $("back").addEventListener("click", closeCheckout);
  $("search").addEventListener("input", function (e) { renderChains(e.target.value); });

  fetch("/api/config")
    .then(function (r) { return r.json(); })
    .then(function (data) {
      if (data.error) throw new Error(data.error);
      config = data;
      renderProducts();
      renderNetworks();
    })
    .catch(function (e) { showError("The demo could not load: " + e.message); $("checkout").hidden = false; $("pick").hidden = true; });
})();
