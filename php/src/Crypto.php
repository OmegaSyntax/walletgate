<?php

declare(strict_types=1);

namespace Walletgate;

use Walletgate\BigMath as M;

final class Crypto
{
    public const P_HEX = 'fffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f';
    public const N_HEX = 'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141';
    public const GX_HEX = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
    public const GY_HEX = '483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8';
    public const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
    private const BECH32 = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';

    private static array $c = [];
    private static ?array $rc = null;

    private static function k(string $name): mixed
    {
        $key = M::backend() . $name;
        if (!isset(self::$c[$key])) {
            self::$c[$key] = match ($name) {
                'p' => M::fromHex(self::P_HEX),
                'n' => M::fromHex(self::N_HEX),
                'g' => [M::fromHex(self::GX_HEX), M::fromHex(self::GY_HEX)],
                'sqrt' => M::div(M::add(M::fromHex(self::P_HEX), M::of(1)), M::of(4)),
                'pm2' => M::sub(M::fromHex(self::P_HEX), M::of(2)),
            };
        }
        return self::$c[$key];
    }

    public static function n(): mixed
    {
        return self::k('n');
    }

    private static function mm(mixed $a, mixed $b): mixed
    {
        return M::mod(M::mul($a, $b), self::k('p'));
    }

    private static function inv(mixed $a): mixed
    {
        return M::powmod($a, self::k('pm2'), self::k('p'));
    }

    private static function jDouble(?array $q): ?array
    {
        if ($q === null || M::isZero($q[1])) {
            return null;
        }
        $p = self::k('p');
        [$x, $y, $z] = $q;
        $yy = self::mm($y, $y);
        $s = M::mod(M::mul(M::of(4), self::mm($x, $yy)), $p);
        $m = M::mod(M::mul(M::of(3), self::mm($x, $x)), $p);
        $x3 = M::mod(M::sub(self::mm($m, $m), M::mul(M::of(2), $s)), $p);
        $y3 = M::mod(M::sub(self::mm($m, M::sub($s, $x3)), M::mul(M::of(8), self::mm($yy, $yy))), $p);
        $z3 = M::mod(M::mul(M::of(2), self::mm($y, $z)), $p);
        return [$x3, $y3, $z3];
    }

    private static function jAddAffine(?array $q, array $a): ?array
    {
        if ($q === null) {
            return [$a[0], $a[1], M::of(1)];
        }
        $p = self::k('p');
        [$x1, $y1, $z1] = $q;
        $zz = self::mm($z1, $z1);
        $u2 = self::mm($a[0], $zz);
        $s2 = self::mm($a[1], self::mm($z1, $zz));
        $h = M::mod(M::sub($u2, $x1), $p);
        $r = M::mod(M::sub($s2, $y1), $p);
        if (M::isZero($h)) {
            return M::isZero($r) ? self::jDouble($q) : null;
        }
        $hh = self::mm($h, $h);
        $hhh = self::mm($h, $hh);
        $v = self::mm($x1, $hh);
        $x3 = M::mod(M::sub(M::sub(self::mm($r, $r), $hhh), M::mul(M::of(2), $v)), $p);
        $y3 = M::mod(M::sub(self::mm($r, M::sub($v, $x3)), self::mm($y1, $hhh)), $p);
        $z3 = self::mm($z1, $h);
        return [$x3, $y3, $z3];
    }

    private static function affine(?array $q): ?array
    {
        if ($q === null) {
            return null;
        }
        $zi = self::inv($q[2]);
        $zi2 = self::mm($zi, $zi);
        return [self::mm($q[0], $zi2), self::mm($q[1], self::mm($zi, $zi2))];
    }

    public static function mulAdd(mixed $k, ?array $plus = null): ?array
    {
        $bits = '';
        foreach (str_split(M::toBytes($k, 32)) as $byte) {
            $bits .= str_pad(decbin(ord($byte)), 8, '0', STR_PAD_LEFT);
        }
        $g = self::k('g');
        $q = null;
        foreach (str_split(ltrim($bits, '0')) as $bit) {
            $q = self::jDouble($q);
            if ($bit === '1') {
                $q = self::jAddAffine($q, $g);
            }
        }
        if ($plus !== null) {
            $q = self::jAddAffine($q, $plus);
        }
        return self::affine($q);
    }

    public static function lift(string $pub): array
    {
        if (strlen($pub) !== 33 || ($pub[0] !== "\x02" && $pub[0] !== "\x03")) {
            throw new \InvalidArgumentException('not a compressed public key');
        }
        $p = self::k('p');
        $x = M::fromBytes(substr($pub, 1));
        $y2 = M::mod(M::add(self::mm(self::mm($x, $x), $x), M::of(7)), $p);
        $y = M::powmod($y2, self::k('sqrt'), $p);
        if (M::cmp($x, $p) >= 0 || M::cmp(self::mm($y, $y), $y2) !== 0) {
            throw new \InvalidArgumentException('public key is not on the curve');
        }
        if (M::isOdd($y) !== (ord($pub[0]) === 3)) {
            $y = M::sub($p, $y);
        }
        return [$x, $y];
    }

    public static function serialize(array $point, bool $compressed = true): string
    {
        if ($compressed) {
            return chr(M::isOdd($point[1]) ? 3 : 2) . M::toBytes($point[0], 32);
        }
        return "\x04" . M::toBytes($point[0], 32) . M::toBytes($point[1], 32);
    }

    public static function negateY(array $point): array
    {
        return [$point[0], M::sub(self::k('p'), $point[1])];
    }

    public static function sha256(string $data): string
    {
        return hash('sha256', $data, true);
    }

    public static function sha256d(string $data): string
    {
        return self::sha256(self::sha256($data));
    }

    public static function hash160(string $data): string
    {
        return hash('ripemd160', self::sha256($data), true);
    }

    public static function ripemd160(string $data): string
    {
        return hash('ripemd160', $data, true);
    }

    public static function hmacSha512(string $key, string $data): string
    {
        return hash_hmac('sha512', $data, $key, true);
    }

    private static function rol(int $x, int $n): int
    {
        return $n === 0 ? $x : (($x << $n) | (($x >> (64 - $n)) & ((1 << $n) - 1)));
    }

    public static function keccak256(string $data): string
    {
        if (PHP_INT_SIZE !== 8) {
            throw new ConfigError('walletgate needs 64-bit PHP');
        }
        if (self::$rc === null) {
            $hex = ['0000000000000001', '0000000000008082', '800000000000808a', '8000000080008000', '000000000000808b',
                '0000000080000001', '8000000080008081', '8000000000008009', '000000000000008a', '0000000000000088',
                '0000000080008009', '000000008000000a', '000000008000808b', '800000000000008b', '8000000000008089',
                '8000000000008003', '8000000000008002', '8000000000000080', '000000000000800a', '800000008000000a',
                '8000000080008081', '8000000000008080', '0000000080000001', '8000000080008008'];
            self::$rc = array_map(fn ($h) => unpack('J', hex2bin($h))[1], $hex);
        }
        $rot = [[0, 36, 3, 41, 18], [1, 44, 10, 45, 2], [62, 6, 43, 15, 61], [28, 55, 25, 21, 56], [27, 20, 39, 8, 14]];
        $rate = 136;
        $msg = $data . "\x01";
        $msg .= str_repeat("\0", (($rate - strlen($msg) % $rate) % $rate));
        $msg[strlen($msg) - 1] = chr(ord($msg[strlen($msg) - 1]) | 0x80);
        $a = array_fill(0, 25, 0);
        foreach (str_split($msg, $rate) as $block) {
            for ($i = 0; $i < 17; $i++) {
                $a[$i] ^= unpack('P', substr($block, 8 * $i, 8))[1];
            }
            foreach (self::$rc as $rc) {
                $c = [];
                for ($x = 0; $x < 5; $x++) {
                    $c[$x] = $a[$x] ^ $a[$x + 5] ^ $a[$x + 10] ^ $a[$x + 15] ^ $a[$x + 20];
                }
                for ($x = 0; $x < 5; $x++) {
                    $d = $c[($x + 4) % 5] ^ self::rol($c[($x + 1) % 5], 1);
                    for ($y = 0; $y < 25; $y += 5) {
                        $a[$x + $y] ^= $d;
                    }
                }
                $b = array_fill(0, 25, 0);
                for ($x = 0; $x < 5; $x++) {
                    for ($y = 0; $y < 5; $y++) {
                        $b[$y + 5 * ((2 * $x + 3 * $y) % 5)] = self::rol($a[$x + 5 * $y], $rot[$x][$y]);
                    }
                }
                for ($i = 0; $i < 25; $i++) {
                    $row = 5 * intdiv($i, 5);
                    $a[$i] = $b[$i] ^ (~$b[($i + 1) % 5 + $row] & $b[($i + 2) % 5 + $row]);
                }
                $a[0] ^= $rc;
            }
        }
        $out = '';
        for ($i = 0; $i < 4; $i++) {
            $out .= pack('P', $a[$i]);
        }
        return $out;
    }

    public static function b58encode(string $data): string
    {
        $n = M::fromBytes($data);
        $out = '';
        $fifty8 = M::of(58);
        while (M::cmp($n, M::of(0)) > 0) {
            $out = self::B58[(int) M::str(M::mod($n, $fifty8))] . $out;
            $n = M::div($n, $fifty8);
        }
        $zeros = strlen($data) - strlen(ltrim($data, "\0"));
        return str_repeat('1', $zeros) . $out;
    }

    public static function b58decode(string $text): string
    {
        $n = M::of(0);
        $fifty8 = M::of(58);
        for ($i = 0, $len = strlen($text); $i < $len; $i++) {
            $pos = strpos(self::B58, $text[$i]);
            if ($pos === false) {
                throw new \InvalidArgumentException('invalid character ' . json_encode($text[$i]));
            }
            $n = M::add(M::mul($n, $fifty8), M::of($pos));
        }
        $zeros = strlen($text) - strlen(ltrim($text, '1'));
        $hex = M::toHex($n);
        return str_repeat("\0", $zeros) . ($hex === '0' ? '' : hex2bin($hex));
    }

    public static function b58encodeCheck(string $payload): string
    {
        return self::b58encode($payload . substr(self::sha256d($payload), 0, 4));
    }

    public static function b58decodeCheck(string $text): string
    {
        $data = self::b58decode($text);
        $payload = substr($data, 0, -4);
        if (strlen($data) < 5 || substr(self::sha256d($payload), 0, 4) !== substr($data, -4)) {
            throw new \InvalidArgumentException('bad checksum, it was not copied correctly');
        }
        return $payload;
    }

    private static function polymod(array $values): int
    {
        $gen = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
        $chk = 1;
        foreach ($values as $v) {
            $top = $chk >> 25;
            $chk = (($chk & 0x1ffffff) << 5) ^ $v;
            for ($i = 0; $i < 5; $i++) {
                if (($top >> $i) & 1) {
                    $chk ^= $gen[$i];
                }
            }
        }
        return $chk;
    }

    public static function toWords(string $data): array
    {
        $acc = 0;
        $bits = 0;
        $out = [];
        foreach (str_split($data) as $ch) {
            $acc = (($acc << 8) | ord($ch)) & 0xfff;
            $bits += 8;
            while ($bits >= 5) {
                $bits -= 5;
                $out[] = ($acc >> $bits) & 31;
            }
        }
        if ($bits) {
            $out[] = ($acc << (5 - $bits)) & 31;
        }
        return $out;
    }

    public static function bech32Encode(string $hrp, array $words, bool $bech32m = false): string
    {
        $expanded = [];
        foreach (str_split($hrp) as $ch) {
            $expanded[] = ord($ch) >> 5;
        }
        $expanded[] = 0;
        foreach (str_split($hrp) as $ch) {
            $expanded[] = ord($ch) & 31;
        }
        $mod = self::polymod(array_merge($expanded, $words, [0, 0, 0, 0, 0, 0])) ^ ($bech32m ? 0x2bc830a3 : 1);
        $out = $hrp . '1';
        foreach (array_merge($words, array_map(fn ($i) => ($mod >> (5 * (5 - $i))) & 31, range(0, 5))) as $d) {
            $out .= self::BECH32[$d];
        }
        return $out;
    }

    public static function segwitAddress(string $hrp, int $version, string $program): string
    {
        return self::bech32Encode($hrp, array_merge([$version], self::toWords($program)), $version > 0);
    }

    public static function cashaddr(string $prefix, int $version, string $payload): string
    {
        $words = self::toWords(chr($version) . $payload);
        $values = array_merge(array_map(fn ($ch) => ord($ch) & 31, str_split($prefix)), [0], $words, array_fill(0, 8, 0));
        $gen = [0x98f2bc8e61, 0x79b76d99e2, 0xf33e5fb3c4, 0xae2eabe2a8, 0x1e4f43e470];
        $chk = 1;
        foreach ($values as $v) {
            $top = $chk >> 35;
            $chk = (($chk & 0x07ffffffff) << 5) ^ $v;
            for ($i = 0; $i < 5; $i++) {
                if (($top >> $i) & 1) {
                    $chk ^= $gen[$i];
                }
            }
        }
        $chk ^= 1;
        $out = '';
        foreach (array_merge($words, array_map(fn ($i) => ($chk >> (5 * (7 - $i))) & 31, range(0, 7))) as $d) {
            $out .= self::BECH32[$d];
        }
        return $out;
    }

    public static function versionBytes(int $value): string
    {
        $out = '';
        do {
            $out = chr($value & 0xff) . $out;
            $value >>= 8;
        } while ($value > 0);
        return $out;
    }

    public static function ed25519OnCurve(string $raw): bool
    {
        if (strlen($raw) !== 32) {
            return false;
        }
        $p = M::fromHex('7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffed');
        $d = M::fromHex('52036cee2b6ffe738cc740797779e89800700a4d4141d8ab75eb4dca135978a3');
        $sign = ord($raw[31]) >> 7;
        $raw[31] = chr(ord($raw[31]) & 0x7f);
        $y = M::fromBytes(strrev($raw));
        if (M::cmp($y, $p) >= 0) {
            return false;
        }
        $yy = M::mod(M::mul($y, $y), $p);
        $u = M::mod(M::sub($yy, M::of(1)), $p);
        $v = M::mod(M::add(M::mul($d, $yy), M::of(1)), $p);
        $x2 = M::mod(M::mul($u, M::powmod($v, M::sub($p, M::of(2)), $p)), $p);
        if (M::isZero($x2)) {
            return $sign === 0;
        }
        return M::cmp(M::powmod($x2, M::div(M::sub($p, M::of(1)), M::of(2)), $p), M::of(1)) === 0;
    }

    public static function taggedHash(string $tag, string $data): string
    {
        $t = self::sha256($tag);
        return self::sha256($t . $t . $data);
    }

    public static function crc16(string $data): int
    {
        $crc = 0;
        foreach (str_split($data) as $ch) {
            $crc ^= ord($ch) << 8;
            for ($i = 0; $i < 8; $i++) {
                $crc = ($crc & 0x8000 ? ($crc << 1) ^ 0x1021 : $crc << 1) & 0xffff;
            }
        }
        return $crc;
    }
}
