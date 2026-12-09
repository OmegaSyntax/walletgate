# Laravel

Full example: [examples/php/laravel](../../examples/php/laravel).

Bind `Selfpay\Gateway` as a singleton in a service provider (register `onPaid` there), inject it into routes or
controllers, and schedule `checkDue()` every minute:

```php
Schedule::call(fn () => app(\Selfpay\Gateway::class)->checkDue())->everyMinute()->withoutOverlapping();
```

Set `SELFPAY_STORE` to your app's MySQL/PostgreSQL URL to keep orders next to your other tables.
