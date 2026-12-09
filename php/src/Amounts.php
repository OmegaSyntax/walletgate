<?php

declare(strict_types=1);

namespace Walletgate;

use Walletgate\BigMath as M;

final class Amounts
{
    public static function parse(mixed $text): array
    {
        if (!is_string($text) && !is_int($text) && !is_float($text)) {
            throw new \InvalidArgumentException('not a positive decimal number');
        }
        if (is_float($text)) {
            $text = json_encode($text);
        }
        if (!preg_match('/^\s*(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?\s*$/', (string) $text, $m) || (($m[1] ?? '') === '' && ($m[2] ?? '') === '')) {
            throw new \InvalidArgumentException('not a positive decimal number: ' . json_encode($text));
        }
        $whole = $m[1] ?? '';
        $frac = $m[2] ?? '';
        $exp = (int) ($m[3] ?? 0);
        $digits = ltrim($whole . $frac, '0');
        $value = M::of($digits === '' ? '0' : $digits);
        $scale = strlen($frac) - $exp;
        if ($scale < 0) {
            return [M::mul($value, M::pow10(-$scale)), 0];
        }
        return [$value, $scale];
    }

    public static function ceilDiv(mixed $a, mixed $b): mixed
    {
        $q = M::div($a, $b);
        return M::isZero(M::mod($a, $b)) ? $q : M::add($q, M::of(1));
    }

    public static function scaled(string $usd, ?string $rate, int $places): mixed
    {
        [$u, $us] = self::parse($usd);
        if ($rate === null) {
            return self::ceilDiv(M::mul($u, M::pow10($places)), M::pow10($us));
        }
        [$r, $rs] = self::parse($rate);
        if (M::isZero($r)) {
            throw new \InvalidArgumentException('rate is zero');
        }
        return self::ceilDiv(M::mul($u, M::pow10($rs + $places)), M::mul($r, M::pow10($us)));
    }

    public static function fixed(mixed $scaled, int $places): string
    {
        $text = str_pad(M::str($scaled), $places + 1, '0', STR_PAD_LEFT);
        return $places ? substr($text, 0, -$places) . '.' . substr($text, -$places) : $text;
    }

    public static function orderAmount(string $usd, ?string $rate, int $places, int $decimals): array
    {
        $scaled = self::scaled($usd, $rate, $places);
        return [self::fixed($scaled, $places), M::str(M::mul($scaled, M::pow10($decimals - $places)))];
    }

    public static function toleranceBp(mixed $percent): int
    {
        [$value, $scale] = self::parse($percent);
        $bp = M::div(M::mul($value, M::of(100)), M::pow10($scale));
        return M::cmp($bp, M::of(5000)) > 0 ? 5000 : (int) M::str($bp);
    }

    public static function enough(string $units, int $bp): string
    {
        $u = M::of($units);
        return M::str(M::sub($u, M::div(M::mul($u, M::of($bp)), M::of(10000))));
    }

    public static function remaining(string $units, string $received, int $decimals, int $places): string
    {
        $left = M::sub(M::of($units), M::of($received));
        if (M::cmp($left, M::of(0)) < 0) {
            $left = M::of(0);
        }
        return self::fixed(self::ceilDiv($left, M::pow10($decimals - $places)), $places);
    }

    public static function display(string $units, int $decimals): string
    {
        $text = $decimals ? self::fixed(M::of($units), $decimals) : M::str(M::of($units));
        return str_contains($text, '.') ? rtrim(rtrim($text, '0'), '.') : $text;
    }

    public static function normalize(mixed $text): string
    {
        [$value, $scale] = self::parse($text);
        return self::display(M::str($value), $scale);
    }

    public static function cmp(string $a, string $b): int
    {
        return M::cmp(M::of($a), M::of($b));
    }
}
