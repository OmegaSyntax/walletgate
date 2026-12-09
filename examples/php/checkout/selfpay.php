<?php

declare(strict_types=1);

require_once is_file(__DIR__ . '/vendor/autoload.php') ? __DIR__ . '/vendor/autoload.php' : __DIR__ . '/../../../php/autoload.php';

@mkdir(dirname(__DIR__) . '/selfpay-data', 0700, true);

$gateway = Selfpay\Gateway::fromEnv(null, [
    'store' => getenv('SELFPAY_STORE') ?: 'sqlite:' . dirname(__DIR__) . '/selfpay-data/selfpay.db',
]);

$gateway->onPaid(function (array $order): void {
    file_put_contents(__DIR__ . '/paid.log', date('c') . " {$order['id']} {$order['ref']} {$order['amount']} {$order['symbol']}\n", FILE_APPEND);
});

return $gateway;
