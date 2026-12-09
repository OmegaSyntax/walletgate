# Plain PHP and shared hosting

Full example: [examples/php/checkout](../../examples/php/checkout).

PHP-FPM can't keep a background loop, so payments are checked in two ways at once:

1. **On demand**: the checkout page polls your `status.php` every 12 s and that request calls
   `$gateway->checkOrder($id)` (at most one chain read per order per 10 s, stored in the database).
2. **Cron**: `php vendor/bin/walletgate-check /path/walletgate.php` every minute runs `checkDue()` for all open orders and
   late payments. `walletgate.php` builds the gateway, registers `onPaid` and ends with `return $gateway;`.

Requirements: PHP 8.1+, 64-bit, `json`, `pdo` with `pdo_sqlite` or `pdo_mysql`, and `gmp` or `bcmath`. HTTP uses
curl when present, otherwise PHP streams (which need `openssl` for https). No `exec`, no daemons.
