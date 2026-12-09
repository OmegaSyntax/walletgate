<?php

namespace App\Providers;

use App\Models\Order;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\ServiceProvider;
use Selfpay\Gateway;

class SelfpayServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        $this->app->singleton(Gateway::class, function () {
            $gateway = Gateway::fromEnv(null, ['logger' => fn (string $message) => Log::warning($message)]);
            $gateway->onPaid(function (array $order): void {
                Order::where('selfpay_id', $order['id'])->firstOrFail()->markPaid();
            });
            $gateway->onReview(function (array $order): void {
                Log::warning("selfpay order {$order['id']} needs review: {$order['review_reason']}");
            });
            return $gateway;
        });
    }
}
