<?php

declare(strict_types=1);

namespace Walletgate;

use Walletgate\BigMath as M;
use Walletgate\Crypto as C;

final class Keys
{
    public const TYPE_NAMES = ['p2wpkh' => 'Native SegWit', 'p2tr' => 'Taproot', 'p2sh-p2wpkh' => 'Nested SegWit', 'p2pkh' => 'Legacy'];

    public static function taprootOutputKey(string $pub): string
    {
        $point = C::lift($pub);
        if (M::isOdd($point[1])) {
            $point = C::negateY($point);
        }
        $tweak = M::fromBytes(C::taggedHash('TapTweak', M::toBytes($point[0], 32)));
        $output = M::cmp($tweak, C::n()) < 0 ? C::mulAdd($tweak, $point) : null;
        if ($output === null) {
            throw new \InvalidArgumentException('index gives no valid taproot key, skip it');
        }
        return M::toBytes($output[0], 32);
    }

    private static function keccakAddress(string $pub): string
    {
        return substr(C::keccak256(substr(C::serialize(C::lift($pub), false), 1)), 12);
    }

    public static function evmAddress(string $pub): string
    {
        $hex = bin2hex(self::keccakAddress($pub));
        $digest = bin2hex(C::keccak256($hex));
        $out = '0x';
        for ($i = 0; $i < 40; $i++) {
            $out .= hexdec($digest[$i]) >= 8 ? strtoupper($hex[$i]) : $hex[$i];
        }
        return $out;
    }

    public static function tronAddress(string $pub): string
    {
        return C::b58encodeCheck("\x41" . self::keccakAddress($pub));
    }

    public static function utxoAddress(string $family, string $kind, string $pub): string
    {
        $spec = Chains::families()[$family];
        return match ($kind) {
            'p2wpkh' => C::segwitAddress($spec['hrp'], 0, C::hash160($pub)),
            'p2tr' => C::segwitAddress($spec['hrp'], 1, self::taprootOutputKey($pub)),
            'p2sh-p2wpkh' => C::b58encodeCheck(C::versionBytes($spec['p2sh']) . C::hash160("\x00\x14" . C::hash160($pub))),
            'p2pkh' => isset($spec['cashaddr'])
                ? C::cashaddr($spec['cashaddr'], 0, C::hash160($pub))
                : C::b58encodeCheck(C::versionBytes($spec['p2pkh']) . C::hash160($pub)),
            default => throw new \InvalidArgumentException("unknown address type $kind"),
        };
    }

    public static function ckdPub(string $key, string $chainCode, int $index): array
    {
        if ($index < 0 || $index >= 2 ** 31) {
            throw new \InvalidArgumentException('index out of range');
        }
        $digest = C::hmacSha512($chainCode, $key . pack('N', $index));
        $tweak = M::fromBytes(substr($digest, 0, 32));
        $child = M::cmp($tweak, C::n()) < 0 ? C::mulAdd($tweak, C::lift($key)) : null;
        if ($child === null) {
            throw new \InvalidArgumentException("index $index gives no valid key, skip it");
        }
        return [C::serialize($child), substr($digest, 32)];
    }

    public static function tonParse(string $text): array
    {
        $text = trim($text);
        if (str_contains($text, ':')) {
            [$wc, $hex] = explode(':', $text, 2);
            if (!preg_match('/^-?\d+$/', $wc) || !preg_match('/^[0-9a-fA-F]*$/', $hex) || strlen($hex) % 2) {
                throw new \InvalidArgumentException('this is not a TON address');
            }
            if (strlen($hex) !== 64) {
                throw new \InvalidArgumentException('a raw TON address has 64 hex characters after the colon');
            }
            return [(int) $wc, hex2bin($hex), null];
        }
        if (strlen($text) !== 48) {
            throw new \InvalidArgumentException('a TON address has 48 characters');
        }
        $raw = base64_decode(strtr($text, '-_', '+/'), true);
        if ($raw === false || strlen($raw) !== 36 || C::crc16(substr($raw, 0, 34)) !== unpack('n', substr($raw, 34))[1]) {
            throw new \InvalidArgumentException('bad checksum, the address was not copied correctly');
        }
        $flags = ord($raw[0]);
        if ($flags & 0x80) {
            throw new \InvalidArgumentException('this is a testnet address');
        }
        if ($flags !== 0x11 && $flags !== 0x51) {
            throw new \InvalidArgumentException('this is not a TON wallet address');
        }
        $wc = ord($raw[1]);
        return [$wc > 127 ? $wc - 256 : $wc, substr($raw, 2, 32), $flags === 0x11];
    }

    public static function tonFriendly(int $workchain, string $account, bool $bounceable = false): string
    {
        $body = chr($bounceable ? 0x11 : 0x51) . chr($workchain & 0xff) . $account;
        return strtr(base64_encode($body . pack('n', C::crc16($body))), '+/', '-_');
    }

    public static function tonRaw(string $text): string
    {
        [$wc, $account] = self::tonParse($text);
        return $wc . ':' . bin2hex($account);
    }

    public static function vectors(): array
    {
        return json_decode((string) file_get_contents(Chains::dataDir() . '/vectors.json'), true);
    }

    public static function selftest(bool $full = true): void
    {
        $v = self::vectors();
        foreach ($v['hashes'] as $item) {
            $data = hex2bin($item['hex']);
            $got = match ($item['fn']) {
                'keccak256' => C::keccak256($data),
                'ripemd160' => C::ripemd160($data),
                default => C::hash160($data),
            };
            if (bin2hex($got) !== $item['out']) {
                throw new \RuntimeException("{$item['fn']} self-test failed");
            }
        }
        foreach ($v['keys'] as $item) {
            $account = new AccountKey($item['key'], $item['family']);
            if ($account->kind !== $item['kind'] || $account->id !== $item['account_id']) {
                throw new \RuntimeException("{$item['family']} {$item['kind']} key self-test failed");
            }
            foreach ($item['addresses'] as $index => $address) {
                if (!$full && (int) $index > 1) {
                    continue;
                }
                if ($account->address((int) $index) !== $address) {
                    throw new \RuntimeException("{$item['family']} {$item['kind']} address self-test failed at index $index");
                }
            }
        }
        foreach ($v['ton']['forms'] as $item) {
            [$wc, $acc, $bounceable] = self::tonParse($item['friendly']);
            if ($wc . ':' . bin2hex($acc) !== $item['raw'] || self::tonFriendly($wc, $acc, (bool) $bounceable) !== $item['friendly']) {
                throw new \RuntimeException("TON address self-test failed for {$item['friendly']}");
            }
        }
    }

    private static bool $passed = false;

    public static function ensureSelftest(): void
    {
        if (self::$passed) {
            return;
        }
        $name = 'walletgate-selftest-' . substr(hash('sha256', implode('|', [
            Gateway::VERSION, PHP_VERSION, M::backend(), (string) filemtime(Chains::dataDir() . '/vectors.json'), __DIR__,
        ])), 0, 16);
        $dirs = array_values(array_filter([getenv('WALLETGATE_CACHE_DIR') ?: null, sys_get_temp_dir(), Chains::dataDir()], fn ($d) => $d && @is_dir($d)));
        foreach ($dirs as $dir) {
            if (@is_file("$dir/$name")) {
                self::$passed = true;
                return;
            }
        }
        self::selftest(false);
        foreach ($dirs as $dir) {
            if (@is_writable($dir) && @file_put_contents("$dir/$name", 'ok') !== false) {
                break;
            }
        }
        self::$passed = true;
    }
}

interface Account
{
    public function address(int $index = 0): string;
}

final class AccountKey implements Account
{
    public string $model = 'A';
    public string $family;
    public string $kind;
    public string $label;
    public string $id;
    private string $chainCode;
    private string $key;
    private ?array $receive = null;

    public function __construct(string $text, string $family)
    {
        $families = Chains::families();
        if (!isset($families[$family]) || $families[$family]['model'] !== 'A') {
            throw new \InvalidArgumentException("unknown key family $family");
        }
        $text = trim($text);
        if (count(preg_split('/\s+/', $text)) >= 12) {
            throw new \InvalidArgumentException('this looks like a recovery phrase. Never put it on the server, use the account xpub from the setup tool');
        }
        $cut = strrpos($text, ':');
        $kind = $cut === false ? '' : strtolower(trim(substr($text, 0, $cut)));
        $xpub = $cut === false ? $text : trim(substr($text, $cut + 1));
        try {
            $raw = C::b58decodeCheck($xpub);
        } catch (\InvalidArgumentException $e) {
            throw new \InvalidArgumentException('not an extended public key: ' . $e->getMessage());
        }
        if (strlen($raw) !== 78) {
            throw new \InvalidArgumentException('not an extended public key (xpub/zpub)');
        }
        $key = substr($raw, 45);
        if ($key[0] === "\0") {
            throw new \InvalidArgumentException('this is a PRIVATE key (xprv/zprv). Never put it on the server, use the matching xpub/zpub instead');
        }
        C::lift($key);
        $spec = $families[$family];
        $this->family = $family;
        if ($spec['kind'] === 'utxo') {
            $kind = $kind !== '' ? $kind : (Chains::keyVersions()[bin2hex(substr($raw, 0, 4))] ?? 'p2pkh');
            if (!in_array($kind, $spec['types'], true)) {
                throw new \InvalidArgumentException('unknown address type ' . json_encode($kind) . " for $family, use one of: " . implode(', ', $spec['types']));
            }
            $this->kind = $kind;
            $this->label = count($spec['types']) === 1 ? $spec['label'] : $spec['label'] . ' (' . Keys::TYPE_NAMES[$kind] . ')';
        } else {
            if ($kind !== '') {
                throw new \InvalidArgumentException('only BTC and LTC keys take an address type prefix');
            }
            $this->kind = $spec['kind'];
            $this->label = $spec['label'];
        }
        $this->chainCode = substr($raw, 13, 32);
        $this->key = $key;
        $this->id = substr(bin2hex(C::sha256(substr($raw, 13))), 0, 12);
    }

    public function child(int $index): string
    {
        $this->receive ??= Keys::ckdPub($this->key, $this->chainCode, 0);
        return Keys::ckdPub($this->receive[0], $this->receive[1], $index)[0];
    }

    public function address(int $index = 0): string
    {
        $pub = $this->child($index);
        return match ($this->kind) {
            'evm' => Keys::evmAddress($pub),
            'tron' => Keys::tronAddress($pub),
            default => Keys::utxoAddress($this->family, $this->kind, $pub),
        };
    }
}

final class TonAddress implements Account
{
    public string $model = 'B';
    public string $family = 'ton';
    public string $kind = 'ton';
    public string $label = 'TON';
    public string $raw;
    public string $friendly;
    public string $id;

    public function __construct(string $text)
    {
        [$wc, $account] = Keys::tonParse($text);
        if ($wc !== 0) {
            throw new \InvalidArgumentException('use your normal wallet address (workchain 0)');
        }
        $this->raw = '0:' . bin2hex($account);
        $this->friendly = Keys::tonFriendly(0, $account);
        $this->id = substr(hash('sha256', $this->raw), 0, 12);
    }

    public function address(int $index = 0): string
    {
        return $this->friendly;
    }
}

final class Solana
{
    public const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
    public const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';

    public static function tokenAccount(string $owner, string $mint): string
    {
        $seeds = C::b58decode($owner) . C::b58decode(self::TOKEN_PROGRAM) . C::b58decode($mint);
        $tail = C::b58decode(self::ATA_PROGRAM) . 'ProgramDerivedAddress';
        for ($bump = 255; $bump >= 0; $bump--) {
            $digest = C::sha256($seeds . chr($bump) . $tail);
            if (!C::ed25519OnCurve($digest)) {
                return C::b58encode($digest);
            }
        }
        throw new \InvalidArgumentException('no token account address for this owner and mint');
    }
}

final class SolanaAddress implements Account
{
    public string $model = 'B';
    public string $family = 'solana';
    public string $kind = 'solana';
    public string $label = 'Solana';
    public string $text;
    public string $id;

    public function __construct(string $text)
    {
        $text = trim($text);
        if (count(preg_split('/\s+/', $text)) >= 12) {
            throw new \InvalidArgumentException("this looks like a recovery phrase. Never put it on the server, use your wallet's address");
        }
        try {
            $raw = C::b58decode($text);
        } catch (\InvalidArgumentException) {
            throw new \InvalidArgumentException('not a Solana address');
        }
        if (strlen($raw) === 64) {
            throw new \InvalidArgumentException("this is a PRIVATE key. Never put it on the server, use the address from your wallet's Receive screen");
        }
        if (strlen($raw) !== 32) {
            throw new \InvalidArgumentException('not a Solana address (it must be 32 bytes)');
        }
        if (!C::ed25519OnCurve($raw)) {
            throw new \InvalidArgumentException("this is not a wallet address (maybe a token account). Use the address from your wallet's Receive screen");
        }
        $this->text = C::b58encode($raw);
        $this->id = substr(hash('sha256', $raw), 0, 12);
    }

    public function address(int $index = 0): string
    {
        return $this->text;
    }
}
