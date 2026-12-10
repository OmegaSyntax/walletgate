# Troubleshooting

**A customer paid, but my wallet app shows nothing.**
The money is on that order's own address, not on the first address your app shows. It belongs to your recovery
phrase and is safe. [Where is my money?](GETTING-PAID.md) shows how to see it and move it to your main address.

**The self-check addresses don't match my wallet app.**
The key is for a different address type, account or passphrase. Run `walletgate-tools setup` again and paste the
address your app shows on its Receive screen; the tool searches for it and prints the right key. If your app moved on
to a newer address after earlier payments, the self-check shows #0, the first one the app ever showed. Don't take
payments on that chain until it matches.

**"can't check <chain> right now, so no address was handed out".**
Before handing out an address, walletgate reads the chain to make sure the address was never used. When every endpoint
fails it refuses the order instead of guessing. Causes: the public endpoint is down or rate-limiting you. Fixes: try
again in a minute; add a free API key (`WALLETGATE_TRONGRID_API_KEY`, `WALLETGATE_TONCENTER_API_KEY`); or point
`WALLETGATE_<CHAIN>_API` at your own node or a paid RPC.

**PHP: "SSL certificate problem: unable to get local issuer certificate".**
PHP's curl has no CA certificate list (common on Windows and some minimal servers). Download `cacert.pem` from
curl.se and set `curl.cainfo = /path/cacert.pem` (and `openssl.cafile`) in `php.ini`.

**PHP: "walletgate needs the gmp or bcmath PHP extension".**
Ask your host to enable either one (cPanel: "Select PHP Version" > Extensions). bcmath works but is slower (about
0.1 s per new address); gmp is about 20 times faster.

**TronGrid returns 429.**
TronGrid without a key throttles quickly. walletgate uses tron-rpc.publicnode.com first; with
`WALLETGATE_TRONGRID_API_KEY` set it uses TronGrid first with your key.

**toncenter returns 429.**
Keyless toncenter allows about one request per second. walletgate waits and retries once and caches reads for 15 s.
Get a free key from the toncenter bot (@tonapibot) and set `WALLETGATE_TONCENTER_API_KEY`.

**The customer paid to an exchange deposit address, or the shop's TON address is an exchange address.**
Exchanges credit deposits by their own memo, not yours. Always set your own wallet address.

**The customer paid on TON without the memo.**
The money is in your wallet, but walletgate can't tell which order it belongs to. Check your wallet history and use
`approve` on the order if you're sure (or deliver by hand).

**The customer sent the right amount minus the exchange fee.**
Up to `WALLETGATE_TOLERANCE_PERCENT` (default 1%) short still completes. More than that shows the remaining amount; if the
time runs out, the order goes to review.

**An order stays "confirming".**
The chain hasn't reached the confirmation count yet (Bitcoin can take 30 minutes or more when blocks are slow). After
2 days without confirming it goes to review.

**WordPress: orders don't update when nobody is on the site.**
WP-Cron only runs on page visits. Add a real cron job (`wget -q -O - https://your-shop/wp-cron.php?doing_wp_cron`)
every minute and set `define('DISABLE_WP_CRON', true);`.

**Vercel / serverless: orders disappear.**
The SQLite file is lost between invocations. Use PostgreSQL or MongoDB in `WALLETGATE_STORE`.

**"address self-test failed, refusing to run".**
The maths on this machine gives a wrong address for a known test key. Don't take payments; open an issue with your
OS, language version and (PHP) whether gmp or bcmath is used.

**Solana: "every solana endpoint failed" or HTTP 429.**
The free public Solana servers allow few requests per minute, and publicnode only keeps recent history. Get a free
RPC key (Helius, QuickNode, Alchemy…) and set `WALLETGATE_SOLANA_API=https://…` to that URL.

**Zcash checks fail.**
Zcash has one free data source, 3xpl's sandbox API. While it is down or limits you, Zcash orders can't be checked and
new Zcash orders are refused; the rest keeps working. If you have another 3xpl-compatible endpoint, set
`WALLETGATE_ZEC_API=3xpl:https://…` (Dogecoin and Bitcoin Cash take the same `<kind>:<url>` form, with kind `bitcore`,
`blockcypher`, `dogechain`, `haskoin` or `3xpl`).

**A Solana customer sent from an exchange and the order wasn't matched.**
Exchanges don't add the hidden reference. The payment only matches if the customer put the order's memo in the
exchange's memo field. Otherwise the money is in your wallet but no order is linked to it: check the explorer and
deliver (or refund) by hand. The checkout warns customers about this.

