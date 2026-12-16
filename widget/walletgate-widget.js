(function (root) {
  "use strict";

  // Per error-correction level (ISO/IEC 18004 table 9): ECC codewords per block and number of blocks, by version.
  var ECC_PER_BLOCK = {
    M: [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
    Q: [-1, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
    H: [-1, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  };
  var BLOCKS = {
    M: [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
    Q: [-1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
    H: [-1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
  };
  // The two error-correction bits of the format information: M recovers ~15% of the code, Q ~25%, H ~30%.
  var ECC_FORMAT = { M: 0, Q: 3, H: 2 };

  function rawModules(ver) {
    var result = (16 * ver + 128) * ver + 64;
    if (ver >= 2) {
      var align = Math.floor(ver / 7) + 2;
      result -= (25 * align - 10) * align - 55;
      if (ver >= 7) result -= 36;
    }
    return result;
  }

  function dataCodewords(ver, ecc) {
    return Math.floor(rawModules(ver) / 8) - ECC_PER_BLOCK[ecc][ver] * BLOCKS[ecc][ver];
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
    var level = options.ecc || "M";
    if (!ECC_FORMAT.hasOwnProperty(level)) throw new Error("ecc must be M, Q or H");
    var ver = options.version || 0;
    if (!ver) {
      for (ver = 1; ver <= 40; ver++) if (4 + (ver < 10 ? 8 : 16) + bytes.length * 8 <= dataCodewords(ver, level) * 8) break;
      if (ver > 40) throw new Error("text too long for a QR code");
    }
    var cap = dataCodewords(ver, level) * 8;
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

    var blocks = BLOCKS[level][ver];
    var eccLen = ECC_PER_BLOCK[level][ver];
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
      var d = (ECC_FORMAT[level] << 3) | mask;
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

  // The square left blank for a logo, in modules: about 24% of the code's width, centred. Only used with ecc "H",
  // which can rebuild up to 30% of the code, so the hidden ~6% leaves plenty of margin for a camera.
  function qrLogoHole(n) {
    var k = Math.round(n * 0.24);
    if ((n - k) % 2) k++;
    return { start: (n - k) / 2, size: k };
  }

  function roundedRect(x, y, w, r) {
    return "M" + (x + r) + " " + y + "h" + (w - 2 * r) + "a" + r + " " + r + " 0 0 1 " + r + " " + r + "v" + (w - 2 * r) +
      "a" + r + " " + r + " 0 0 1 " + -r + " " + r + "h" + (2 * r - w) + "a" + r + " " + r + " 0 0 1 " + -r + " " + -r +
      "v" + (2 * r - w) + "a" + r + " " + r + " 0 0 1 " + r + " " + -r + "z";
  }

  var gradients = 0;

  // qrSvg(text, px) draws plain square modules. With opts.logo (an image URL) the code uses error correction H and
  // shows the logo in the middle (opts.logoShape "circle", the default, or "square"); opts.style "rounded" (the default when there is a logo) draws soft dots and
  // rounded corner eyes. opts.color is the dot colour, or two colours for a diagonal gradient; opts.eyeColor colours
  // the three corner eyes and opts.background the light side. Cameras need contrast: keep the dots and eyes dark
  // (about 4.5:1 or more against the background) and the background light.
  function qrSvg(text, px, opts) {
    opts = opts || {};
    px = px || 200;
    if (!opts.logo && !opts.style && !opts.ecc && !opts.color && !opts.eyeColor && !opts.background) {
      var m0 = qr(text);
      var size0 = m0.length + 8;
      var path0 = "";
      for (var y0 = 0; y0 < m0.length; y0++) for (var x0 = 0; x0 < m0.length; x0++) if (m0[y0][x0]) path0 += "M" + (x0 + 4) + " " + (y0 + 4) + "h1v1h-1z";
      return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + size0 + " " + size0 + '" width="' + px + '" height="' + px +
        '" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="100%" height="100%" fill="#fff"/><path d="' + path0 + '" fill="#000"/></svg>';
    }
    var m = qr(text, { ecc: opts.logo ? "H" : opts.ecc || "M" });
    var n = m.length;
    var size = n + 8;
    var colors = [].concat(opts.color || "#000");
    var background = opts.background || "#fff";
    var eyeColor = opts.eyeColor || colors[0];
    var rounded = opts.style !== "square";
    var hole = opts.logo ? qrLogoHole(n) : null;
    function inFinder(x, y) { return (x < 7 && y < 7) || (x >= n - 7 && y < 7) || (x < 7 && y >= n - 7); }
    function inHole(x, y) { return hole && x >= hole.start && x < hole.start + hole.size && y >= hole.start && y < hole.start + hole.size; }
    var dots = "";
    for (var y = 0; y < n; y++) {
      for (var x = 0; x < n; x++) {
        if (!m[y][x] || inFinder(x, y) || inHole(x, y)) continue;
        dots += rounded ? roundedRect(x + 4.05, y + 4.05, 0.9, 0.3) : "M" + (x + 4) + " " + (y + 4) + "h1v1h-1z";
      }
    }
    var eyes = "";
    [[0, 0], [n - 7, 0], [0, n - 7]].forEach(function (c) {
      var ex = c[0] + 4;
      var ey = c[1] + 4;
      if (rounded) eyes += roundedRect(ex, ey, 7, 2.2) + roundedRect(ex + 1, ey + 1, 5, 1.5) + roundedRect(ex + 2, ey + 2, 3, 1);
      else eyes += "M" + ex + " " + ey + "h7v7h-7zM" + (ex + 1) + " " + (ey + 1) + "v5h5v-5zM" + (ex + 2) + " " + (ey + 2) + "h3v3h-3z";
    });
    var fill = esc(colors[0]);
    var defs = "";
    if (colors.length > 1) {
      var id = "wg-qr-grad-" + ++gradients;
      defs = '<defs><linearGradient id="' + id + '" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="' + esc(colors[0]) +
        '"/><stop offset="1" stop-color="' + esc(colors[1]) + '"/></linearGradient></defs>';
      fill = "url(#" + id + ")";
    }
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + size + " " + size + '" width="' + px + '" height="' + px +
      '" role="img" aria-label="QR code">' + defs + '<rect width="100%" height="100%" fill="' + esc(background) + '"/>' +
      '<path d="' + dots + '" fill="' + fill + '"' + (rounded ? "" : ' shape-rendering="crispEdges"') + "/>" +
      '<path d="' + eyes + '" fill="' + esc(eyeColor) + '" fill-rule="evenodd"/>';
    if (hole) {
      // The plate and the logo take the logo's own shape: a circle (the default) or, with logoShape "square", a rounded
      // square, so a square logo fills its gap instead of being cut into a circle.
      var square = opts.logoShape === "square";
      var plateX = hole.start + 4 + 0.15;
      var plateW = hole.size - 0.3;
      var inset = 0.9;
      var logoX = hole.start + 4 + inset;
      var logoW = hole.size - 2 * inset;
      var plate = square
        ? '<rect x="' + plateX + '" y="' + plateX + '" width="' + plateW + '" height="' + plateW + '" rx="' + plateW * 0.24 + '"'
        : '<circle cx="' + (plateX + plateW / 2) + '" cy="' + (plateX + plateW / 2) + '" r="' + plateW / 2 + '"';
      svg += plate + ' fill="#fff" stroke="' + esc(eyeColor) + '" stroke-opacity=".18" stroke-width=".3"/>';
      var clip = "wg-qr-clip-" + ++gradients;
      var clipShape = square
        ? '<rect x="' + logoX + '" y="' + logoX + '" width="' + logoW + '" height="' + logoW + '" rx="' + logoW * 0.22 + '"/>'
        : '<circle cx="' + (logoX + logoW / 2) + '" cy="' + (logoX + logoW / 2) + '" r="' + logoW / 2 + '"/>';
      svg += '<clipPath id="' + clip + '">' + clipShape + "</clipPath>" +
        '<image href="' + esc(opts.logo) + '" x="' + logoX + '" y="' + logoX + '" width="' + logoW + '" height="' + logoW +
        '" preserveAspectRatio="xMidYMid slice" clip-path="url(#' + clip + ')"/>';
    }
    return svg + "</svg>";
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
    qrLink: "Payment link",
    qrAddress: "Address only",
    qrLinkHint: "Wallets that read payment links fill in the network, coin and amount. If yours says not supported, choose Address only.",
    qrAddressHint: "Works in any wallet or exchange app: pick the network and enter the amount yourself.",
    qrAddressMemoHint: "Works in any wallet or exchange app: pick the network, then enter the amount and the memo yourself.",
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
    ".walletgate a{color:#0969da}" +
    ".walletgate .sp-qr-mode{display:inline-flex;gap:2px;margin-top:8px;padding:2px;border-radius:8px;background:#f6f8fa}" +
    ".walletgate .sp-qr-mode button{margin:0;border:0;background:none;padding:3px 10px}" +
    ".walletgate .sp-qr-mode button[aria-pressed=true]{background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.15)}" +
    ".walletgate .sp-qr-hint{font-size:12px;color:#57606a;margin-top:4px}";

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
    // "link" shows payment_uri (network, coin and amount filled in for wallets that read it); "address" shows the bare
    // address, which every wallet and exchange app can scan. EIP-681 (ethereum:) and Solana Pay (solana:) links are
    // refused as "not supported" by many apps, so those start on the address; BIP 21 and TON links are widely read and
    // start on the link. options.qrMode ("link" or "address") picks the start for every order.
    var qrMode = null;
    function startMode(o) {
      if (options.qrMode === "link" || options.qrMode === "address") return options.qrMode;
      return /^(ethereum|solana):/.test(o.payment_uri || "") ? "address" : "link";
    }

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
      var html = '<div class="walletgate sp-' + esc(o.status) + '"><h3>' + esc(o.amount) + " " + esc(o.symbol) + "</h3>";
      if (open) {
        html += '<div class="sp-row sp-network"><div class="sp-label">' + esc(t.network) + "</div>" + esc(o.chain_name) + "</div>";
        html += '<div class="sp-row sp-amount"><div class="sp-label">' + esc(t.send) + "</div><code>" + esc(o.amount) + "</code>" + copyButton(o.amount) + "</div>";
        html += '<div class="sp-row sp-address"><div class="sp-label">' + esc(t.to) + "</div><code>" + esc(o.address) + "</code>" + copyButton(o.address) + "</div>";
        if (o.memo) {
          html += '<div class="sp-row sp-memo"><div class="sp-label">' + esc(memoLabel) + "</div><code>" + esc(o.memo) + "</code>" + copyButton(o.memo) +
            '<div class="sp-warn">' + esc(t.memoWarn) + "</div></div>";
        }
        if (o.status === "waiting") {
          try {
            var logo = typeof options.qrLogo === "function" ? options.qrLogo(o) : options.qrLogo;
            var look = logo || options.qrStyle || options.qrColor || options.qrEyeColor || options.qrBackground
              ? { logo: logo, logoShape: options.qrLogoShape, style: options.qrStyle, color: options.qrColor, eyeColor: options.qrEyeColor,
                background: options.qrBackground }
              : undefined;
            var hasLink = o.payment_uri && o.payment_uri !== o.address;
            var showLink = hasLink && (qrMode || startMode(o)) === "link";
            html += '<div class="sp-row sp-qr">' + qrSvg(showLink ? o.payment_uri : o.address, options.qrSize || 200, look);
            if (hasLink) {
              html += '<div class="sp-qr-mode" role="group">' +
                '<button type="button" data-qr="link" aria-pressed="' + showLink + '">' + esc(t.qrLink) + "</button>" +
                '<button type="button" data-qr="address" aria-pressed="' + !showLink + '">' + esc(t.qrAddress) + "</button></div>" +
                '<div class="sp-qr-hint">' + esc(showLink ? t.qrLinkHint : o.memo ? t.qrAddressMemoHint : t.qrAddressHint) + "</div>";
            }
            html += "</div>";
          } catch (e) {}
        }
        if (o.wallet_url) html += '<div class="sp-row sp-wallet"><a href="' + esc(o.wallet_url) + '" target="_blank" rel="noopener">' + esc(t.openWallet) + "</a></div>";
        if (o.remaining) html += '<div class="sp-row sp-warn sp-partial">' + fill(t.received, { got: o.received_amount, left: o.remaining, symbol: o.symbol }) + "</div>";
        html += '<div class="sp-row sp-small sp-notes">' + fill(t.only, { symbol: o.symbol, chain: o.chain_name }) + " " + esc(t.exchange) + "</div>";
        html += '<div class="sp-row sp-small sp-timer">' + esc(t.left) + ': <span data-countdown></span></div>';
      }
      html += '<div class="sp-row sp-status">' + fill(t.status[o.status] || o.status, { eta: o.eta }) + "</div>";
      if (o.explorer_url) html += '<div class="sp-row sp-small sp-explorer"><a href="' + esc(o.explorer_url) + '" target="_blank" rel="noopener">' + esc(t.explorer) + "</a></div>";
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
      var mode = event.target.closest && event.target.closest("[data-qr]");
      if (mode) {
        qrMode = mode.getAttribute("data-qr");
        render();
        var again = el.querySelector('[data-qr="' + qrMode + '"]');
        if (again) again.focus();
        return;
      }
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

  var api = { mount: mount, qr: qr, qrSvg: qrSvg, qrLogoHole: qrLogoHole, text: TEXT };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.WalletgateWidget = api;
})(typeof self !== "undefined" ? self : this);
