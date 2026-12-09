# Laravel

```bash
composer require walletgate/walletgate
```

1. Put the `WALLETGATE_*` lines from the owner tool in `.env`. To keep orders in your app's database, set
   `WALLETGATE_STORE` to the same MySQL/PostgreSQL URL, e.g. `mysql://user:pass@127.0.0.1:3306/shop`
   (tables are named `walletgate_orders` and `walletgate_counters`).
2. Register the gateway once (`app/Providers/WalletgateServiceProvider.php` below) and add the provider to
   `bootstrap/providers.php`.
3. Routes (`routes/web.php` below): create an order, show it with the widget, and a status endpoint the widget polls.
4. Scheduler (`routes/console.php` below), and the usual Laravel cron line on the server:
   `* * * * * cd /path/to/app && php artisan schedule:run >> /dev/null 2>&1`

Because `env()` is not available after `php artisan config:cache`, read the values in `config/services.php`
(`'walletgate' => ['evm' => env('WALLETGATE_EVM_KEY'), ...]`) or call `Gateway::fromEnv($_ENV)` as below when you
don't cache config.
