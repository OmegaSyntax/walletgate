# WordPress / WooCommerce plugin

`walletgate-woocommerce/` is a complete WooCommerce payment gateway. The release zip `walletgate-woocommerce.zip` already
contains the library (`lib/`) and the widget; to build it yourself:

```bash
mkdir -p walletgate-woocommerce/lib
cp -r ../../../php/src ../../../php/data ../../../php/autoload.php walletgate-woocommerce/lib/
cp ../../../widget/walletgate-widget.js walletgate-woocommerce/
zip -r walletgate-woocommerce.zip walletgate-woocommerce
```

Install: Plugins > Add New > Upload, activate, then WooCommerce > Settings > Payments > Crypto (walletgate). Paste the
public keys from `walletgate-tools setup`. The settings page shows the self-check table: compare it with your wallet app.

- The store currency must be USD (amounts are priced in USD).
- Orders are kept in your WordPress database (`wp_walletgate_orders`, `wp_walletgate_counters`).
- The thank-you page shows the amount, address, memo, QR and a live status; it polls `admin-ajax.php`, and each poll
  checks that order (at most once per 10 s).
- WP-Cron checks open orders every minute. WP-Cron only runs when someone visits the site, so on a quiet shop add a
  real cron job and turn WP-Cron's page-load trigger off:

```
* * * * * wget -q -O - "https://your-shop.example/wp-cron.php?doing_wp_cron" >/dev/null 2>&1
```

and `define('DISABLE_WP_CRON', true);` in `wp-config.php`.
- Orders that need you (short, late or stuck payments) go to "On hold"; use the order actions
  "walletgate: approve" / "walletgate: reject" on the order screen.
