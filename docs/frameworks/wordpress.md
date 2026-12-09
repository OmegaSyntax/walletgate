# WordPress / WooCommerce

Full plugin: [examples/php/wordpress](../../examples/php/wordpress).

Upload `walletgate-woocommerce.zip`, activate, paste your public keys in WooCommerce > Settings > Payments > Crypto
(walletgate), and compare the self-check table with your wallet app. The thank-you page shows the payment widget; WP-Cron
checks open orders every minute (add a real cron job on quiet shops). Orders needing review go "On hold" with
"approve"/"reject" order actions. The store currency must be USD.
