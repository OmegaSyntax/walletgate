<?php

declare(strict_types=1);

namespace Walletgate;

interface PriceSource
{
    public function usd(array $coin): string;
}

final class Rates implements PriceSource
{
    public const CACHE_SECONDS = 60;

    private array $cache = [];
    private $fetch;
    private $clock;
    private $log;

    public function __construct(?callable $fetch = null, ?callable $clock = null, ?callable $log = null)
    {
        $this->fetch = $fetch ?? [Http::class, 'json'];
        $this->clock = $clock ?? 'time';
        $this->log = $log ?? static function (string $message): void {
            error_log($message);
        };
    }

    public static function sources(): array
    {
        return [
            'coinbase' => fn (callable $f, string $t) => $f('https://api.coinbase.com/v2/prices/' . rawurlencode($t) . '-USD/spot')['data']['amount'],
            'coingecko' => fn (callable $f, string $t) => $f('https://api.coingecko.com/api/v3/simple/price?' . http_build_query(['ids' => $t, 'vs_currencies' => 'usd']))[$t]['usd'],
            'binance' => fn (callable $f, string $t) => $f('https://api.binance.com/api/v3/ticker/price?symbol=' . rawurlencode($t))['price'],
        ];
    }

    public function usd(array $coin): string
    {
        $price = $coin['price'] ?? [];
        ksort($price);
        $key = json_encode($price);
        $now = (int) ($this->clock)();
        if (isset($this->cache[$key]) && $now - $this->cache[$key][1] < self::CACHE_SECONDS) {
            return $this->cache[$key][0];
        }
        foreach (self::sources() as $name => $source) {
            $ticker = $coin['price'][$name] ?? null;
            if (!$ticker) {
                continue;
            }
            try {
                $value = Amounts::normalize($source($this->fetch, $ticker));
            } catch (\Throwable $e) {
                ($this->log)("walletgate: $name price for {$coin['symbol']} failed: {$e->getMessage()}");
                continue;
            }
            if (!BigMath::isZero(Amounts::parse($value)[0])) {
                $this->cache[$key] = [$value, $now];
                return $value;
            }
        }
        throw new PriceError("no price feed answered for {$coin['symbol']}");
    }
}
