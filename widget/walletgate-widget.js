(function (root) {
  "use strict";

  var ECC_PER_BLOCK = [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28];
  var BLOCKS = [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49];

  function rawModules(ver) {
    var result = (16 * ver + 128) * ver + 64;
    if (ver >= 2) {
      var align = Math.floor(ver / 7) + 2;
      result -= (25 * align - 10) * align - 55;
      if (ver >= 7) result -= 36;
    }
    return result;
  }

  function dataCodewords(ver) {
    return Math.floor(rawModules(ver) / 8) - ECC_PER_BLOCK[ver] * BLOCKS[ver];
  }

  function gfMul(x, y) {
    var z = 0;
    for (var i = 7; i >= 0; i--) {
      z = (z << 1) ^ ((z >>> 7) * 0x11d);
      z ^= ((y >>> i) & 1) * x;
    }
    return z & 0xff;
  }

  function rsDivisor(degree) {
    var result = [];
    for (var i = 0; i < degree - 1; i++) result.push(0);
    result.push(1);
    var r = 1;
    for (i = 0; i < degree; i++) {
      for (var j = 0; j < result.length; j++) {
        result[j] = gfMul(result[j], r);
        if (j + 1 < result.length) result[j] ^= result[j + 1];
      }
      r = gfMul(r, 0x02);
    }
    return result;
  }

  function rsRemainder(data, divisor) {
    var result = divisor.map(function () { return 0; });
    data.forEach(function (b) {
      var factor = b ^ result.shift();
      result.push(0);
      divisor.forEach(function (coef, i) { result[i] ^= gfMul(coef, factor); });
    });
    return result;
  }

  function alignmentPositions(ver) {
    if (ver === 1) return [];
    var count = Math.floor(ver / 7) + 2;
    var step = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (count * 2 - 2)) * 2;
    var result = [6];
    for (var pos = ver * 4 + 10; result.length < count; pos -= step) result.splice(1, 0, pos);
    return result;
  }

  function utf8(text) {
    var bytes = [];
    var s = unescape(encodeURIComponent(text));
    for (var i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i));
    return bytes;
  }

  function maskBit(mask, x, y) {
    switch (mask) {
      case 0: return (x + y) % 2 === 0;
      case 1: return y % 2 === 0;
      case 2: return x % 3 === 0;
      case 3: return (x + y) % 3 === 0;
      case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
      case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
      case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
      default: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
    }
  }

  function penalty(m) {
    var size = m.length;
    var score = 0;
    var dark = 0;
    function line(get) {
      for (var a = 0; a < size; a++) {
        var run = 1;
        var bits = "";
        for (var b = 0; b < size; b++) {
          var v = get(a, b);
          bits += v ? "1" : "0";
          if (b > 0 && v === get(a, b - 1)) run++;
          else {
            if (run >= 5) score += run - 2;
            run = 1;
          }
        }
        if (run >= 5) score += run - 2;
        var padded = "0000" + bits + "0000";
        for (var i = 0; i + 11 <= padded.length; i++) {
          var part = padded.substr(i, 11);
          if (part === "10111010000" || part === "00001011101") score += 40;
        }
      }
    }
    line(function (y, x) { return m[y][x]; });
    line(function (x, y) { return m[y][x]; });
    for (var y = 0; y < size; y++) {
      for (var x = 0; x < size; x++) {
        if (m[y][x]) dark++;
        if (x < size - 1 && y < size - 1 && m[y][x] === m[y][x + 1] && m[y][x] === m[y + 1][x] && m[y][x] === m[y + 1][x + 1]) score += 3;
      }
    }
    return score + Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
  }

  function qr(text, options) {
    options = options || {};
    var bytes = utf8(text);
    var ver = options.version || 0;
    if (!ver) {
      for (ver = 1; ver <= 40; ver++) if (4 + (ver < 10 ? 8 : 16) + bytes.length * 8 <= dataCodewords(ver) * 8) break;
      if (ver > 40) throw new Error("text too long for a QR code");
    }
    var cap = dataCodewords(ver) * 8;
    var bits = [];
    function put(value, len) { for (var i = len - 1; i >= 0; i--) bits.push((value >>> i) & 1); }
    put(4, 4);
    put(bytes.length, ver < 10 ? 8 : 16);
    bytes.forEach(function (b) { put(b, 8); });
    put(0, Math.min(4, cap - bits.length));
    put(0, (8 - (bits.length % 8)) % 8);
    for (var pad = 0xec; bits.length < cap; pad ^= 0xec ^ 0x11) put(pad, 8);
    var data = [];
    for (var i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(""), 2));

    var blocks = BLOCKS[ver];
    var eccLen = ECC_PER_BLOCK[ver];
    var raw = Math.floor(rawModules(ver) / 8);
    var shortBlocks = blocks - (raw % blocks);
    var shortLen = Math.floor(raw / blocks);
    var divisor = rsDivisor(eccLen);
    var parts = [];
    for (var b = 0, k = 0; b < blocks; b++) {
      var dat = data.slice(k, k + shortLen - eccLen + (b < shortBlocks ? 0 : 1));
      k += dat.length;
      var ecc = rsRemainder(dat, divisor);
      if (b < shortBlocks) dat.push(0);
      parts.push(dat.concat(ecc));
    }
    var codewords = [];
    for (i = 0; i < parts[0].length; i++) {
      for (var j = 0; j < parts.length; j++) if (i !== shortLen - eccLen || j >= shortBlocks) codewords.push(parts[j][i]);
    }

    var size = ver * 4 + 17;
    var m = [];
    var fn = [];
    for (i = 0; i < size; i++) {
      m.push([]);
      fn.push([]);
      for (j = 0; j < size; j++) { m[i].push(false); fn[i].push(false); }
    }
    function set(x, y, dark) { m[y][x] = dark; fn[y][x] = true; }
    for (i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    [[3, 3], [size - 4, 3], [3, size - 4]].forEach(function (c) {
      for (var dy = -4; dy <= 4; dy++) for (var dx = -4; dx <= 4; dx++) {
        var d = Math.max(Math.abs(dx), Math.abs(dy));
        var xx = c[0] + dx;
        var yy = c[1] + dy;
        if (xx >= 0 && xx < size && yy >= 0 && yy < size) set(xx, yy, d !== 2 && d !== 4);
      }
    });
    var align = alignmentPositions(ver);
    align.forEach(function (ay, ai) {
      align.forEach(function (ax, aj) {
        var last = align.length - 1;
        if ((ai === 0 && aj === 0) || (ai === 0 && aj === last) || (ai === last && aj === 0)) return;
        for (var dy = -2; dy <= 2; dy++) for (var dx = -2; dx <= 2; dx++) set(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      });
    });
    function drawFormat(mask) {
      var d = mask;
      var rem = d;
      for (var n = 0; n < 10; n++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      var f = ((d << 10) | rem) ^ 0x5412;
      function bit(n) { return ((f >>> n) & 1) !== 0; }
      for (n = 0; n <= 5; n++) set(8, n, bit(n));
      set(8, 7, bit(6));
      set(8, 8, bit(7));
      set(7, 8, bit(8));
      for (n = 9; n < 15; n++) set(14 - n, 8, bit(n));
      for (n = 0; n < 8; n++) set(size - 1 - n, 8, bit(n));
      for (n = 8; n < 15; n++) set(8, size - 15 + n, bit(n));
      set(8, size - 8, true);
    }
    drawFormat(0);
    if (ver >= 7) {
      var rem = ver;
      for (i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
      var vbits = (ver << 12) | rem;
      for (i = 0; i < 18; i++) {
        var on = ((vbits >>> i) & 1) !== 0;
        var a = size - 11 + (i % 3);
        var c = Math.floor(i / 3);
        set(a, c, on);
        set(c, a, on);
      }
    }
    var bit = 0;
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var vert = 0; vert < size; vert++) {
        for (j = 0; j < 2; j++) {
          var x = right - j;
          var y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert;
          if (!fn[y][x] && bit < codewords.length * 8) {
            m[y][x] = ((codewords[bit >>> 3] >>> (7 - (bit & 7))) & 1) !== 0;
            bit++;
          }
        }
      }
    }
    function applyMask(mask) {
      for (var yy = 0; yy < size; yy++) for (var xx = 0; xx < size; xx++) if (!fn[yy][xx] && maskBit(mask, xx, yy)) m[yy][xx] = !m[yy][xx];
    }
    var best = options.mask;
    if (best === undefined || best === null) {
      var lowest = Infinity;
      for (var mask = 0; mask < 8; mask++) {
        applyMask(mask);
        drawFormat(mask);
        var score = penalty(m);
        if (score < lowest) { lowest = score; best = mask; }
        applyMask(mask);
      }
    }
    applyMask(best);
    drawFormat(best);
    return m;
  }

  function qrSvg(text, px) {
    var m = qr(text);
    var size = m.length + 8;
    var path = "";
    for (var y = 0; y < m.length; y++) for (var x = 0; x < m.length; x++) if (m[y][x]) path += "M" + (x + 4) + " " + (y + 4) + "h1v1h-1z";
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + size + " " + size + '" width="' + (px || 200) + '" height="' + (px || 200) +
      '" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="100%" height="100%" fill="#fff"/><path d="' + path + '" fill="#000"/></svg>';
  }

  var TEXT = {
    send: "Send exactly",
    network: "Network",
    to: "To this address",
    memo: "Comment / memo (required)",
    tag: "Destination tag (required)",
    memoWarn: "Add this exactly, or the payment can't be matched to your order. On an exchange, put it in the MEMO / Tag field.",
    copy: "Copy",
    copied: "Copied",
    openWallet: "Open in wallet",
    explorer: "View on explorer",
    left: "Time left",
    exchange: "Paying from an exchange? The amount that arrives must be at least the amount above, so add the withdrawal fee.",
    only: "Send only {symbol} on {chain}. Other coins or networks are lost.",
    received: "Received {got} {symbol} so far. Send the remaining {left} {symbol} to the same address.",
    status: {
      waiting: "Waiting for your payment. This page updates by itself.",
      confirming: "Payment found. Waiting for blockchain confirmations (about {eta}).",
      paid: "Paid. Thank you!",
      done: "Paid. Thank you!",
      approved: "Approved. Thank you!",
      expired: "This order expired. Don't send anything to this address now.",
      cancelled: "This order was cancelled. Don't send anything to this address.",
      review: "The shop is checking this payment by hand. No need to pay again.",
      rejected: "This payment was not approved. Please contact the shop.",
    },
  };

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function fill(t, o) {
    return t.replace(/\{(\w+)\}/g, function (_, k) { return esc(o[k]); });
  }

  var CSS = ".walletgate{font:15px/1.45 system-ui,sans-serif;max-width:420px;border:1px solid #d0d4da;border-radius:10px;padding:16px;color:#1b1f24;background:#fff}" +
    ".walletgate h3{margin:0 0 8px;font-size:20px}.walletgate .sp-row{margin:10px 0}.walletgate .sp-label{font-size:12px;color:#57606a;text-transform:uppercase;letter-spacing:.03em}" +
    ".walletgate code{display:block;word-break:break-all;background:#f6f8fa;border-radius:6px;padding:6px 8px;font-size:14px}" +
    ".walletgate button{margin-top:4px;border:1px solid #d0d4da;background:#f6f8fa;border-radius:6px;padding:3px 10px;cursor:pointer;font:inherit;font-size:13px}" +
    ".walletgate .sp-warn{background:#fff8c5;border:1px solid #d4a72c;border-radius:6px;padding:8px;font-size:13px}" +
    ".walletgate .sp-qr{text-align:center}.walletgate .sp-status{font-weight:600}.walletgate .sp-small{font-size:13px;color:#57606a}" +
    ".walletgate a{color:#0969da}";

  function mount(target, options) {
    var el = typeof target === "string" ? document.querySelector(target) : target;
    if (!el) throw new Error("walletgate widget: element not found");
    options = options || {};
    var t = options.text || TEXT;
    if (!document.getElementById("walletgate-css")) {
      var style = document.createElement("style");
      style.id = "walletgate-css";
      style.textContent = CSS;
      document.head.appendChild(style);
    }
    var order = options.order || null;
    var timer = null;
    var ticker = null;
    var stopped = false;

    function copyButton(value) {
      return '<button type="button" data-copy="' + esc(value) + '">' + esc(t.copy) + "</button>";
    }

    function render() {
      if (!order) {
        el.innerHTML = '<div class="walletgate">…</div>';
        return;
      }
      var o = order;
      var open = o.status === "waiting" || o.status === "confirming";
      var memoLabel = o.memo_kind === "destination_tag" ? t.tag : t.memo;
      var html = '<div class="walletgate"><h3>' + esc(o.amount) + " " + esc(o.symbol) + "</h3>";
      if (open) {
        html += '<div class="sp-row"><div class="sp-label">' + esc(t.network) + "</div>" + esc(o.chain_name) + "</div>";
        html += '<div class="sp-row"><div class="sp-label">' + esc(t.send) + "</div><code>" + esc(o.amount) + "</code>" + copyButton(o.amount) + "</div>";
        html += '<div class="sp-row"><div class="sp-label">' + esc(t.to) + "</div><code>" + esc(o.address) + "</code>" + copyButton(o.address) + "</div>";
        if (o.memo) {
          html += '<div class="sp-row"><div class="sp-label">' + esc(memoLabel) + "</div><code>" + esc(o.memo) + "</code>" + copyButton(o.memo) +
            '<div class="sp-warn">' + esc(t.memoWarn) + "</div></div>";
        }
        if (o.status === "waiting") {
          try {
            html += '<div class="sp-row sp-qr">' + qrSvg(o.payment_uri || o.address, options.qrSize || 200) + "</div>";
          } catch (e) {}
        }
        if (o.wallet_url) html += '<div class="sp-row"><a href="' + esc(o.wallet_url) + '" target="_blank" rel="noopener">' + esc(t.openWallet) + "</a></div>";
        if (o.remaining) html += '<div class="sp-row sp-warn">' + fill(t.received, { got: o.received_amount, left: o.remaining, symbol: o.symbol }) + "</div>";
        html += '<div class="sp-row sp-small">' + fill(t.only, { symbol: o.symbol, chain: o.chain_name }) + " " + esc(t.exchange) + "</div>";
        html += '<div class="sp-row sp-small">' + esc(t.left) + ': <span data-countdown></span></div>';
      }
      html += '<div class="sp-row sp-status">' + fill(t.status[o.status] || o.status, { eta: o.eta }) + "</div>";
      if (o.explorer_url) html += '<div class="sp-row sp-small"><a href="' + esc(o.explorer_url) + '" target="_blank" rel="noopener">' + esc(t.explorer) + "</a></div>";
      html += "</div>";
      el.innerHTML = html;
      tick();
    }

    function tick() {
      var span = el.querySelector("[data-countdown]");
      if (!span || !order) return;
      var left = Math.max(0, order.expires_at - Math.floor(Date.now() / 1000));
      var h = Math.floor(left / 3600);
      var mm = Math.floor((left % 3600) / 60);
      var ss = left % 60;
      span.textContent = (h ? h + ":" : "") + (h && mm < 10 ? "0" : "") + mm + ":" + (ss < 10 ? "0" : "") + ss;
    }

    el.addEventListener("click", function (event) {
      var button = event.target.closest && event.target.closest("[data-copy]");
      if (!button) return;
      var value = button.getAttribute("data-copy");
      var done = function () {
        button.textContent = t.copied;
        setTimeout(function () { button.textContent = t.copy; }, 1500);
      };
      if (navigator.clipboard) navigator.clipboard.writeText(value).then(done, function () {});
      else {
        var area = document.createElement("textarea");
        area.value = value;
        document.body.appendChild(area);
        area.select();
        document.execCommand("copy");
        document.body.removeChild(area);
        done();
      }
    });

    function poll() {
      if (stopped || !options.statusUrl) return;
      fetch(options.statusUrl, { headers: { Accept: "application/json" }, credentials: "same-origin" })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (data) {
          if (data && data.id) {
            var changed = !order || data.status !== order.status || data.received !== order.received;
            order = data;
            if (changed) render();
            if (changed && options.onChange) options.onChange(order);
          }
        })
        .catch(function () {})
        .then(function () {
          if (!stopped && (!order || order.status === "waiting" || order.status === "confirming")) {
            timer = setTimeout(poll, (options.pollSeconds || 12) * 1000);
          }
        });
    }

    render();
    ticker = setInterval(tick, 1000);
    if (options.statusUrl) {
      if (order) timer = setTimeout(poll, (options.pollSeconds || 12) * 1000);
      else poll();
    }
    return {
      update: function (o) { order = o; render(); },
      stop: function () { stopped = true; clearTimeout(timer); clearInterval(ticker); },
    };
  }

  var api = { mount: mount, qr: qr, qrSvg: qrSvg, text: TEXT };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.WalletgateWidget = api;
})(typeof self !== "undefined" ? self : this);
