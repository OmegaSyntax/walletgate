<?php

declare(strict_types=1);

namespace Walletgate;

final class BigMath
{
    private static ?bool $gmp = null;

    public static function useGmp(?bool $on = null): bool
    {
        if ($on !== null) {
            if ($on && !extension_loaded('gmp')) {
                throw new \RuntimeException('the gmp extension is not loaded');
            }
            if (!$on && !extension_loaded('bcmath')) {
                throw new \RuntimeException('the bcmath extension is not loaded');
            }
            self::$gmp = $on;
        }
        if (self::$gmp === null) {
            if (extension_loaded('gmp')) {
                self::$gmp = true;
            } elseif (extension_loaded('bcmath')) {
                self::$gmp = false;
            } else {
                throw new ConfigError('walletgate needs the gmp or bcmath PHP extension (ask your host to enable one)');
            }
        }
        return self::$gmp;
    }

    public static function backend(): string
    {
        return self::useGmp() ? 'gmp' : 'bcmath';
    }

    public static function of(int|string $n): mixed
    {
        return self::useGmp() ? gmp_init((string) $n, 10) : (string) $n;
    }

    public static function str(mixed $n): string
    {
        return self::useGmp() ? gmp_strval($n) : (string) $n;
    }

    public static function add(mixed $a, mixed $b): mixed
    {
        return self::useGmp() ? gmp_add($a, $b) : bcadd($a, $b, 0);
    }

    public static function sub(mixed $a, mixed $b): mixed
    {
        return self::useGmp() ? gmp_sub($a, $b) : bcsub($a, $b, 0);
    }

    public static function mul(mixed $a, mixed $b): mixed
    {
        return self::useGmp() ? gmp_mul($a, $b) : bcmul($a, $b, 0);
    }

    public static function div(mixed $a, mixed $b): mixed
    {
        return self::useGmp() ? gmp_div_q($a, $b) : bcdiv($a, $b, 0);
    }

    public static function mod(mixed $a, mixed $m): mixed
    {
        if (self::useGmp()) {
            return gmp_mod($a, $m);
        }
        $r = bcmod($a, $m, 0);
        return $r[0] === '-' ? bcadd($r, $m, 0) : $r;
    }

    public static function powmod(mixed $base, mixed $exp, mixed $m): mixed
    {
        return self::useGmp() ? gmp_powm($base, $exp, $m) : bcpowmod(self::mod($base, $m), $exp, $m, 0);
    }

    public static function pow10(int $n): mixed
    {
        return self::useGmp() ? gmp_pow(10, $n) : bcpow('10', (string) $n, 0);
    }

    public static function cmp(mixed $a, mixed $b): int
    {
        return self::useGmp() ? gmp_cmp($a, $b) <=> 0 : bccomp($a, $b, 0);
    }

    public static function isZero(mixed $a): bool
    {
        return self::cmp($a, self::of(0)) === 0;
    }

    public static function isOdd(mixed $a): bool
    {
        if (self::useGmp()) {
            return gmp_intval(gmp_and($a, 1)) === 1;
        }
        return ((int) substr($a, -1)) % 2 === 1;
    }

    public static function fromHex(string $hex): mixed
    {
        $hex = ltrim($hex, '0');
        if ($hex === '') {
            return self::of(0);
        }
        if (self::useGmp()) {
            return gmp_init($hex, 16);
        }
        $n = '0';
        foreach (str_split(str_pad($hex, (int) ceil(strlen($hex) / 7) * 7, '0', STR_PAD_LEFT), 7) as $chunk) {
            $n = bcadd(bcmul($n, '268435456', 0), (string) hexdec($chunk), 0);
        }
        return $n;
    }

    public static function toHex(mixed $n): string
    {
        if (self::useGmp()) {
            $hex = gmp_strval($n, 16);
        } else {
            $hex = '';
            while (bccomp($n, '0', 0) > 0) {
                $hex = str_pad(dechex((int) bcmod($n, '268435456', 0)), 7, '0', STR_PAD_LEFT) . $hex;
                $n = bcdiv($n, '268435456', 0);
            }
            $hex = ltrim($hex, '0');
        }
        if ($hex === '' || $hex === '0') {
            return '0';
        }
        return strlen($hex) % 2 ? '0' . $hex : $hex;
    }

    public static function fromBytes(string $bytes): mixed
    {
        return self::fromHex(bin2hex($bytes));
    }

    public static function toBytes(mixed $n, int $length): string
    {
        $hex = self::toHex($n);
        if ($hex === '0') {
            $hex = '';
        }
        return hex2bin(str_pad($hex, $length * 2, '0', STR_PAD_LEFT));
    }
}
