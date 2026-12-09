# WordPress / WooCommerce plugin

`selfpay-woocommerce/` is a complete WooCommerce payment gateway. The release zip `selfpay-woocommerce.zip` already
contains the library (`lib/`) and the widget; to build it yourself:

```bash
mkdir -p selfpay-woocommerce/lib
cp -r ../../../php/src ../../../php/data ../../../php/autoload.php selfpay-woocommerce/lib/
cp ../../../widget/selfpay-widget.js selfpay-woocommerce/
zip -r selfpay-woocommerce.zip selfpay-woocommerce
```

Install: Plugins > Add New > Upload, activate, then WooCommerce > Settings > Payments > Crypto (selfpay). Paste the
public keys from `selfpay-wallet setup`. The settings page shows the self-check table: compare it with your wallet app.

- The store currency must be USD (amounts are priced in USD).
- Orders are kept in your WordPress database (`wp_selfpay_orders`, `wp_selfpay_counters`).
- The thank-you page shows the amount, address, memo, QR and a live status; it polls `admin-ajax.php`, and each poll
  checks that order (at most once per 10 s).
- WP-Cron checks open orders every minute. WP-Cron only runs when someone visits the site, so on a quiet shop add a
  real cron job and turn WP-Cron's page-load trigger off:

```
* * * * * wget -q -O - "https://your-shop.example/wp-cron.php?doing_wp_cron" >/dev/null 2>&1
```

and `define('DISABLE_WP_CRON', true);` in `wp-config.php`.
- Orders that need you (short, late or stuck payments) go to "On hold"; use the order actions
  "selfpay: approve" / "selfpay: reject" on the order screen.
