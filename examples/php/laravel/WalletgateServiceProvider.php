<?php

namespace App\Providers;

use App\Models\Order;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\ServiceProvider;
use Walletgate\Gateway;

class WalletgateServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        $this->app->singleton(Gateway::class, function () {
            $gateway = Gateway::fromEnv(null, ['logger' => fn (string $message) => Log::warning($message)]);
            $gateway->onPaid(function (array $order): void {
                Order::where('walletgate_id', $order['id'])->firstOrFail()->markPaid();
            });
            $gateway->onReview(function (array $order): void {
                Log::warning("walletgate order {$order['id']} needs review: {$order['review_reason']}");
            });
            return $gateway;
        });
    }
}
