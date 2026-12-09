# Plain PHP checkout (works on shared hosting)

Files: `selfpay.php` (builds the gateway and your `onPaid` delivery, ends with `return $gateway;`), `index.php` (pick a
coin), `pay.php` (shows the widget), `status.php` (the endpoint the widget polls; each call runs a check of that order,
at most once per 10 seconds).

1. Upload this folder, plus `selfpay-widget.js` from `/widget`, and the library: either `composer require selfpay/selfpay`
   here, or unzip the release zip and fix the `require_once` path in `selfpay.php`.
2. Put your `SELFPAY_*` settings in the environment (cPanel: "Environment variables", or `SetEnv` lines in `.htaccess`,
   or pass them in the array in `selfpay.php`). Keep the SQLite file **outside** the public folder: the default above
   writes `../selfpay-data/selfpay.db`.
3. Add a cron job so payments are seen even when nobody has the page open (cPanel > Cron Jobs, every minute):

```
* * * * * php /home/YOU/public_html/vendor/bin/selfpay-check /home/YOU/public_html/checkout/selfpay.php
```

Without Composer, use `php /home/YOU/selfpay/bin/selfpay-check /home/YOU/public_html/checkout/selfpay.php`.
