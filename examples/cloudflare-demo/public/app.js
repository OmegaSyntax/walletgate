(function () {
  // Coins that have their own icon in /logos/coins; the rest use their network's logo.
  var COIN_LOGOS = { USDT: "usdt.svg", USDC: "usdc.svg", BTC: "btc.svg", ETH: "eth.svg", LTC: "ltc.svg", DOGE: "doge.svg",
    BCH: "bch.svg", ZEC: "zec.svg", SOL: "sol.svg", TRX: "trx.svg", BNB: "bnb.svg", AVAX: "avax.svg", POL: "matic.svg",
    xDAI: "dai.svg", TON: "ton.svg", HYPE: "hype.svg", MON: "mon.svg", S: "s.svg", CELO: "celo.svg", MNT: "mnt.svg" };
  var COIN_NAMES = { USDT: "Tether", USDC: "USD Coin", BTC: "Bitcoin", ETH: "Ether", SOL: "Solana", TRX: "TRON", BNB: "BNB",
    TON: "Toncoin", LTC: "Litecoin", DOGE: "Dogecoin", BCH: "Bitcoin Cash", ZEC: "Zcash", POL: "Polygon", AVAX: "Avalanche",
    HYPE: "Hyperliquid", MON: "Monad", S: "Sonic", CELO: "Celo", MNT: "Mantle", xDAI: "xDAI" };
  // Brand colours, used to tint each coin's QR code (darkened until a camera still reads it easily).
  var BRAND = { BTC: "#f7931a", ETH: "#627eea", USDT: "#26a17b", USDC: "#2775ca", SOL: "#9945ff", TRX: "#ef0027", BNB: "#f3ba2f",
    TON: "#0098ea", LTC: "#345d9d", DOGE: "#c2a633", BCH: "#8dc351", ZEC: "#f4b728", POL: "#8247e5", AVAX: "#e84142",
    HYPE: "#50d2c1", MON: "#836ef9", S: "#3d4a7a", CELO: "#35d07f", MNT: "#65b3ae", xDAI: "#3e6957" };
  // Shown first, in this order; everything else follows by how many networks it is on.
  var POPULAR = ["USDT", "USDC", "BTC", "ETH", "SOL", "TRX", "BNB", "TON", "LTC", "DOGE"];
  var PRODUCT_ICONS = {
    coffee: '<path d="M7 13h17v7a8 8 0 0 1-8 8h-1a8 8 0 0 1-8-8z"/><path d="M24 15h2.5a3.5 3.5 0 0 1 0 7H24"/><path d="M12 5c-1.5 2 1.5 3 0 5M17 5c-1.5 2 1.5 3 0 5"/>',
    stickers: '<path d="M7 7h18v11l-7 7H7z"/><path d="M25 18h-7v7"/><circle cx="13" cy="13" r="1.2"/><circle cx="19" cy="13" r="1.2"/><path d="M12 18c1.2 1.4 2.4 2 4 2"/>',
    ebook: '<path d="M6 8c4-1.5 7-1 10 1.5C19 7 22 6.5 26 8v17c-4-1.5-7-1-10 1.5C13 24 10 23.5 6 25z"/><path d="M16 9.5v17"/>',
  };

  var config = null;
  var coins = [];          // [{symbol, name, logo, networks: [{chain, coin}]}]
  var productId = null;
  var current = { coin: null, network: null };
  var widget = null;
  var dialog = $("checkout");

  function $(id) { return document.getElementById(id); }

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === "text") node.textContent = attrs[k];
      else if (k === "html") node.innerHTML = attrs[k];
      else if (k === "onclick") node.addEventListener("click", attrs[k]);
      else node.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) { if (c) node.appendChild(c); });
    return node;
  }

  function img(src, size, cls) {
    return el("img", { src: src, alt: "", width: String(size), height: String(size), class: cls || "", decoding: "async" });
  }

  // ---- QR colours: the coin's hue, dark enough on a light tint of itself for any phone camera ----

  function rgb(hex) { var n = parseInt(hex.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; }
  function hex(c) { return "#" + c.map(function (v) { return ("0" + Math.round(Math.max(0, Math.min(255, v))).toString(16)).slice(-2); }).join(""); }
  function luminance(c) {
    var l = c.map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2];
  }
  function contrast(a, b) { var x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
  function mix(a, b, t) { return [0, 1, 2].map(function (i) { return a[i] + (b[i] - a[i]) * t; }); }
  // Darken toward a deep, still-saturated shade of the same hue until it reaches the wanted contrast.
  function deepen(c, bg, target) {
    var out = c;
    for (var t = 0; t <= 1 && contrast(out, bg) < target; t += 0.02) out = mix(c, [10, 12, 30], t);
    return out;
  }
  function qrColors(symbol) {
    var brand = rgb(BRAND[symbol] || "#3046f5");
    var bg = mix(brand, [255, 255, 255], 0.94);
    return { background: hex(bg), color: [hex(deepen(brand, bg, 7.5)), hex(deepen(brand, bg, 4.8))], eye: hex(deepen(brand, bg, 8.5)) };
  }

  function chainLogo(chain) { return "/logos/chains/" + chain + ".webp"; }
  function shortName(chain) { return chain.name.replace(/ \(.*\)$/, ""); }

  // ---- coins grouped by symbol --------------------------------------------------------------

  function groupCoins() {
    var bySymbol = {};
    config.chains.forEach(function (chain) {
      chain.coins.forEach(function (coin) {
        var g = bySymbol[coin.symbol];
        if (!g) {
          g = bySymbol[coin.symbol] = { symbol: coin.symbol, name: COIN_NAMES[coin.symbol] || coin.name, networks: [],
            logo: COIN_LOGOS[coin.symbol] ? "/logos/coins/" + COIN_LOGOS[coin.symbol] : null };
        }
        g.networks.push({ chain: chain, coin: coin });
      });
    });
    coins = Object.keys(bySymbol).map(function (s) {
      var g = bySymbol[s];
      if (!g.logo) g.logo = chainLogo(g.networks[0].chain.chain);
      return g;
    });
    coins.sort(function (a, b) {
      var ra = POPULAR.indexOf(a.symbol), rb = POPULAR.indexOf(b.symbol);
      if (ra < 0) ra = 99;
      if (rb < 0) rb = 99;
      return ra - rb || b.networks.length - a.networks.length || a.symbol.localeCompare(b.symbol);
    });
  }

  function coinBySymbol(symbol) {
    for (var i = 0; i < coins.length; i++) if (coins[i].symbol === symbol) return coins[i];
    return null;
  }

  // ---- the shop -----------------------------------------------------------------------------

  function selectProduct(id) {
    productId = id;
    Array.prototype.forEach.call($("products").children, function (row) {
      var on = row.getAttribute("data-id") === id;
      row.setAttribute("aria-checked", on ? "true" : "false");
      row.tabIndex = on ? 0 : -1;
    });
    var p = config.products[id];
    $("checkout-open").textContent = "Pay $" + p.usd + " with crypto";
    $("checkout-open").disabled = false;
  }

  function renderProducts() {
    var box = $("products");
    var ids = Object.keys(config.products);
    ids.forEach(function (id, i) {
      var p = config.products[id];
      var row = el("button", { type: "button", role: "radio", class: "product", "data-id": id, "aria-checked": "false",
        onclick: function () { selectProduct(id); } }, [
        el("span", { class: "product-icon", html: '<svg viewBox="0 0 32 32" aria-hidden="true">' + (PRODUCT_ICONS[id] || PRODUCT_ICONS.coffee) + "</svg>" }),
        el("span", { class: "product-text" }, [
          el("span", { class: "product-name", text: p.name }),
          el("span", { class: "product-desc", text: p.text.replace(/ \(imaginary\)\.?$/, ".") }),
        ]),
        el("span", { class: "product-price", text: "$" + p.usd }),
      ]);
      row.addEventListener("keydown", function (e) {
        var step = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        var next = ids[(i + step + ids.length) % ids.length];
        selectProduct(next);
        box.querySelector('[data-id="' + next + '"]').focus();
      });
      box.appendChild(row);
    });
    selectProduct(ids[0]);
  }

  function renderCoinStrip() {
    var strip = $("coin-strip");
    coins.slice(0, 8).forEach(function (c) { strip.appendChild(img(c.logo, 22)); });
    strip.appendChild(el("span", { text: coins.length > 8 ? "and " + (coins.length - 8) + " more coins" : "" }));
  }

  function renderNetworks() {
    var box = $("networks");
    $("network-count").textContent = String(config.chains.length);
    config.chains.forEach(function (c) {
      box.appendChild(el("li", { title: c.name }, [img(chainLogo(c.chain), 32), el("span", { text: shortName(c) })]));
    });
  }

  // ---- checkout sheet -----------------------------------------------------------------------

  function showStep(step) {
    ["coin", "network", "pay"].forEach(function (s) { $("step-" + s).hidden = s !== step; });
    var order = ["coin", "network", "pay"];
    var at = order.indexOf(step);
    Array.prototype.forEach.call(document.querySelectorAll(".progress li"), function (li) {
      var i = order.indexOf(li.getAttribute("data-step"));
      li.className = i < at ? "done" : i === at ? "now" : "";
      if (i === at) li.setAttribute("aria-current", "step"); else li.removeAttribute("aria-current");
    });
    $("sheet-back").classList.toggle("is-off", step === "coin");
    dialog.setAttribute("data-step", step);
  }

  function setTitle(title, sub) {
    $("sheet-title").textContent = title;
    $("sheet-sub").textContent = sub || "";
  }

  function showError(message) {
    $("error").textContent = message || "";
    $("error").hidden = !message;
  }

  function productLine() {
    var p = config.products[productId];
    return p.name + ", $" + p.usd;
  }

  function coinTile(c) {
    var label = c.networks.length === 1 ? c.name : c.networks.length + " networks";
    return el("button", { type: "button", class: "coin-tile", onclick: function () { chooseCoin(c); } }, [
      img(c.logo, 36),
      el("span", { class: "coin-symbol", text: c.symbol }),
      el("span", { class: "coin-name", text: c.name }),
      el("span", { class: "coin-nets", text: label }),
    ]);
  }

  function networkRow(chain, coin, showCoin) {
    var notes = [el("span", { text: "About " + chain.eta })];
    if (coin.name && coin.name !== coin.symbol) notes.push(el("span", { text: "Sent as " + coin.name }));
    if (chain.model === "B") notes.push(el("span", { class: "tag", text: "Memo needed" }));
    var c = coinBySymbol(coin.symbol);
    var icon = showCoin
      ? el("span", { class: "stack" }, [img(c.logo, 34), img(chainLogo(chain.chain), 18, "badge-logo")])
      : img(chainLogo(chain.chain), 34);
    return el("button", { type: "button", class: "network-row", onclick: function () { pay(c, chain, coin); } }, [
      icon,
      el("span", { class: "network-text" }, [
        el("span", { class: "network-name", text: showCoin ? coin.symbol + " on " + shortName(chain) : chain.name }),
        el("span", { class: "network-notes" }, notes),
      ]),
      el("span", { class: "chev", html: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>' }),
    ]);
  }

  function renderCoins(query) {
    var q = (query || "").trim().toLowerCase();
    var grid = $("coins");
    var nets = $("search-networks");
    grid.textContent = "";
    nets.textContent = "";
    var shown = coins.filter(function (c) {
      return !q || c.symbol.toLowerCase().indexOf(q) === 0 || c.name.toLowerCase().indexOf(q) >= 0;
    });
    shown.forEach(function (c) { grid.appendChild(coinTile(c)); });
    // A network name in the search ("solana", "bep20", "arbitrum") lists what can be paid on that network.
    var rows = 0;
    if (q.length >= 2) {
      config.chains.forEach(function (chain) {
        if (chain.name.toLowerCase().indexOf(q) < 0 && chain.short.toLowerCase().indexOf(q) < 0 && chain.chain.indexOf(q) < 0) return;
        chain.coins.forEach(function (coin) { nets.appendChild(networkRow(chain, coin, true)); rows++; });
      });
    }
    if (rows) nets.insertBefore(el("p", { class: "list-label", text: "On matching networks" }), nets.firstChild);
    grid.hidden = !shown.length;
    nets.hidden = !rows;
    $("no-match").hidden = shown.length > 0 || rows > 0;
  }

  function openCheckout() {
    if (!productId) return;
    current = { coin: null, network: null };
    $("search").value = "";
    renderCoins("");
    showError("");
    toCoinStep();
    if (dialog.showModal) dialog.showModal(); else dialog.setAttribute("open", "");
    document.body.classList.add("sheet-open");
    // Start in the search box on desktop; on phones that would pop the keyboard over the coin list.
    if (window.matchMedia("(min-width: 700px)").matches) $("search").focus();
  }

  function stopWidget() {
    if (widget && widget.stop) widget.stop();
    widget = null;
    $("widget").textContent = "";
  }

  function closeCheckout() {
    stopWidget();
    if (dialog.open) dialog.close();
    document.body.classList.remove("sheet-open");
  }

  function toCoinStep() {
    stopWidget();
    setTitle("Choose a coin", productLine());
    showStep("coin");
  }

  function chooseCoin(c) {
    showError("");
    current.coin = c;
    if (c.networks.length === 1) return pay(c, c.networks[0].chain, c.networks[0].coin);
    toNetworkStep();
  }

  function toNetworkStep() {
    stopWidget();
    var c = current.coin;
    setTitle("Pick a network for " + c.symbol, productLine());
    var list = $("networks-for-coin");
    list.textContent = "";
    c.networks.forEach(function (n) { list.appendChild(networkRow(n.chain, n.coin, false)); });
    showStep("network");
    var first = list.querySelector("button");
    if (first) first.focus();
  }

  function back() {
    showError("");
    if (dialog.getAttribute("data-step") === "pay" && current.coin && current.coin.networks.length > 1) toNetworkStep();
    else toCoinStep();
  }

  function pay(c, chain, coin) {
    showError("");
    current.coin = c;
    current.network = chain;
    stopWidget();
    setTitle("Pay with " + c.symbol, shortName(chain) + " network, " + productLine());
    showStep("pay");
    $("done").hidden = true;
    $("creating").hidden = false;
    var started = productId;
    fetch("/api/orders", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ product: productId, coin: coin.id }) })
      .then(function (r) { return r.json().then(function (body) { return { ok: r.ok, body: body }; }, function () { return { ok: false, body: {} }; }); })
      .then(function (res) {
        if (!res.ok) throw new Error(res.body.error || "The order could not be created. Try again in a minute.");
        if (current.network !== chain || started !== productId || !dialog.open) return;
        var order = res.body;
        var colors = qrColors(c.symbol);
        $("widget").style.setProperty("--qr-bg", colors.background);
        $("widget").style.setProperty("--qr-ink", colors.eye);
        $("creating").hidden = true;
        setTitle("Pay with " + c.symbol, shortName(chain) + " network, order " + order.id.slice(0, 8));
        widget = WalletgateWidget.mount("#widget", {
          order: order,
          statusUrl: "/api/orders/" + order.id,
          pollSeconds: 12,
          qrSize: 232,
          qrLogo: c.logo,
          qrColor: colors.color,
          qrEyeColor: colors.eye,
          qrBackground: colors.background,
          onChange: function (o) {
            if (o.status === "done" || o.status === "paid" || o.status === "approved") {
              $("widget").hidden = true;
              $("done").hidden = false;
              $("sheet-back").classList.add("is-off");
              setTitle("Thank you", productLine());
            }
          },
        });
        $("widget").hidden = false;
      })
      .catch(function (e) {
        $("creating").hidden = true;
        if (c.networks.length > 1) toNetworkStep(); else toCoinStep();
        showError(e.message);
      });
  }

  // ---- wiring -------------------------------------------------------------------------------

  $("checkout-open").addEventListener("click", openCheckout);
  $("sheet-close").addEventListener("click", closeCheckout);
  $("done-close").addEventListener("click", closeCheckout);
  $("sheet-back").addEventListener("click", back);
  $("search").addEventListener("input", function (e) { renderCoins(e.target.value); });
  $("search").addEventListener("keydown", function (e) {
    if (e.key !== "Enter") return;
    var first = document.querySelector("#coins:not([hidden]) .coin-tile, #search-networks:not([hidden]) .network-row");
    if (first) first.click();
  });
  dialog.addEventListener("close", function () { stopWidget(); document.body.classList.remove("sheet-open"); });
  dialog.addEventListener("click", function (e) { if (e.target === dialog) closeCheckout(); });

  Array.prototype.forEach.call(document.querySelectorAll(".install-tabs button"), function (tab, _, all) {
    tab.addEventListener("click", function () {
      Array.prototype.forEach.call(all, function (t) { t.setAttribute("aria-selected", t === tab ? "true" : "false"); });
      $("install-cmd").textContent = tab.getAttribute("data-cmd");
      $("install-copy").textContent = "Copy";
    });
  });
  $("install-copy").addEventListener("click", function () {
    var button = this;
    if (!navigator.clipboard) return;
    navigator.clipboard.writeText($("install-cmd").textContent).then(function () {
      button.textContent = "Copied";
      setTimeout(function () { button.textContent = "Copy"; }, 1500);
    }, function () {});
  });

  fetch("/api/config")
    .then(function (r) { return r.json(); })
    .then(function (data) {
      if (data.error) throw new Error(data.error);
      config = data;
      groupCoins();
      renderProducts();
      renderCoinStrip();
      renderNetworks();
    })
    .catch(function (e) {
      $("products").appendChild(el("p", { class: "error", text: "The shop could not load (" + e.message + "). Reload the page to try again." }));
    });
})();
