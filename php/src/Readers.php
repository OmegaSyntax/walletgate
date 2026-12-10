<?php

declare(strict_types=1);

namespace Walletgate;

use Walletgate\BigMath as M;

final class Seen
{
    public function __construct(public string $total = '0', public string $confirmed = '0', public array $txids = [])
    {
    }
}

interface ChainReader
{
    public function read(array $chain, array $coin, string $address, ?string $memo = null, int $since = 0): Seen;
}

final class Readers implements ChainReader
{
    public const TON_LOOKBACK = 5 * 86400;
    public const TAG_CACHE_SECONDS = 15;
    public const RATE_LIMIT_PAUSE = 1.5;
    private const INTERNAL_TRANSFER = '0x178d4519';
    public const SOLANA_TOKEN_PROGRAM = Solana::TOKEN_PROGRAM;
    private const SOLANA_TX_CACHE = 5000;
    private array $solanaTxs = [];

    private array $cache = [];
    private $sleep;
    private $json;
    private $text;
    private $clock;
    private $log;

    public function __construct(private array $apiKeys = [], ?callable $json = null, ?callable $text = null, ?callable $clock = null, ?callable $log = null, ?callable $sleep = null)
    {
        $this->sleep = $sleep ?? static fn (float $seconds) => usleep((int) ($seconds * 1000000));
        $this->json = $json ?? [Http::class, 'json'];
        $this->text = $text ?? [Http::class, 'text'];
        $this->clock = $clock ?? 'time';
        $this->log = $log ?? static function (string $message): void {
            error_log($message);
        };
    }

    public static function memoMatches(mixed $comment, ?string $memo): bool
    {
        return $memo !== null && $memo !== '' && preg_replace('/[^0-9]/', '', (string) $comment) === $memo;
    }

    public function read(array $chain, array $coin, string $address, ?string $memo = null, int $since = 0, ?string $reference = null): Seen
    {
        return match ($chain['reader']) {
            'explorer' => $this->explorer($chain, $coin, $address),
            'solana' => $this->solana($chain, $coin, $address, $memo, $since, $reference),
            'esplora' => $this->esplora($chain, $address),
            'evm' => $this->evm($chain, $coin, $address),
            'tron' => $this->tron($chain, $coin, $address),
            'ton' => $coin['contract'] !== '' ? $this->tonJetton($chain, $coin, $address, $memo, $since) : $this->ton($chain, $address, $memo, $since),
            default => throw new ChainError("no reader for {$chain['reader']}"),
        };
    }

    private function now(): int
    {
        return (int) ($this->clock)();
    }

    private function each(array $chain, callable $run): mixed
    {
        $error = null;
        foreach ($chain['endpoints'] as $url) {
            for ($attempt = 0; $attempt < 2; $attempt++) {
                try {
                    return $run(rtrim($url, '/'));
                } catch (\Throwable $e) {
                    $error = $e;
                    if ($attempt === 0 && str_contains($e->getMessage(), 'HTTP 429')) {
                        ($this->sleep)(self::RATE_LIMIT_PAUSE);
                        continue;
                    }
                    ($this->log)("walletgate: {$chain['id']} endpoint $url failed: {$e->getMessage()}");
                    break;
                }
            }
        }
        throw new ChainError("every {$chain['id']} endpoint failed, last error: " . ($error ? $error->getMessage() : 'none'));
    }

    private function headers(array $chain, string $url): array
    {
        $key = $chain['api_key'] !== '' ? ($this->apiKeys[$chain['api_key']] ?? null) : null;
        if (!$key) {
            return [];
        }
        if ($chain['reader'] === 'tron' && str_contains($url, 'trongrid.io')) {
            return ['TRON-PRO-API-KEY' => $key];
        }
        if ($chain['reader'] === 'ton' && str_contains($url, 'toncenter.com')) {
            return ['X-API-Key' => $key];
        }
        return [];
    }

    private function cached(string $key, callable $load, int $seconds = self::TAG_CACHE_SECONDS): mixed
    {
        if (isset($this->cache[$key]) && $this->now() - $this->cache[$key][0] < $seconds) {
            return $this->cache[$key][1];
        }
        $value = $load();
        $this->cache[$key] = [$this->now(), $value];
        return $value;
    }

    private function esplora(array $chain, string $address): Seen
    {
        return $this->each($chain, function (string $base) use ($chain, $address): Seen {
            $txs = ($this->json)("$base/address/$address/txs");
            $tip = null;
            $seen = new Seen();
            foreach ($txs as $tx) {
                $amount = M::of(0);
                foreach ($tx['vout'] as $out) {
                    if (($out['scriptpubkey_address'] ?? null) === $address) {
                        $amount = M::add($amount, M::of((string) $out['value']));
                    }
                }
                if (M::isZero($amount)) {
                    continue;
                }
                $seen->txids[] = $tx['txid'];
                $seen->total = M::str(M::add(M::of($seen->total), $amount));
                if (!empty($tx['status']['confirmed'])) {
                    $tip ??= (int) trim(($this->text)("$base/blocks/tip/height"));
                    if ($tip - (int) $tx['status']['block_height'] + 1 >= $chain['confirmations']) {
                        $seen->confirmed = M::str(M::add(M::of($seen->confirmed), $amount));
                    }
                }
            }
            return $seen;
        });
    }

    private function explorer(array $chain, array $coin, string $address): Seen
    {
        $prefix = Chains::families()[$chain['family']]['cashaddr'] ?? null;
        return $this->each($chain, function (string $endpoint) use ($chain, $coin, $address, $prefix): Seen {
            if (!preg_match('#^([a-z0-9]+):(https?://.+)$#', $endpoint, $found)) {
                throw new ChainError("write {$chain['id']} endpoints as <kind>:<url>, e.g. 3xpl:https://sandbox-api.3xpl.com/zcash");
            }
            [$kind, $base] = [$found[1], rtrim($found[2], '/')];
            $pending = '0';
            switch ($kind) {
                case 'bitcore':
                    $data = ($this->json)("$base/address/$address/balance");
                    [$confirmed, $pending] = [(string) $data['confirmed'], (string) $data['unconfirmed']];
                    break;
                case 'blockcypher':
                    $data = ($this->json)("$base/addrs/$address/balance");
                    [$confirmed, $pending] = [(string) $data['balance'], (string) $data['unconfirmed_balance']];
                    break;
                case 'dogechain':
                    $data = ($this->json)("$base/address/balance/$address");
                    if (empty($data['success'])) {
                        throw new ChainError('dogechain: ' . json_encode($data));
                    }
                    [$confirmed, $pending] = [self::decimalUnits($data['confirmed'], $coin['decimals']), self::decimalUnits($data['unconfirmed'], $coin['decimals'])];
                    break;
                case 'haskoin':
                    $data = ($this->json)("$base/address/" . ($prefix ? "$prefix:" : '') . "$address/balance");
                    [$confirmed, $pending] = [(string) $data['confirmed'], (string) $data['unconfirmed']];
                    break;
                case '3xpl':
                    $data = ($this->json)("$base/address/$address?data=balances");
                    $confirmed = '0';
                    foreach ((array) ($data['data']['balances'] ?? []) as $module) {
                        foreach ((array) $module as $item) {
                            $confirmed = M::str(M::add(M::of($confirmed), M::of((string) ($item['balance'] ?? '0'))));
                        }
                    }
                    break;
                default:
                    throw new ChainError("unknown explorer kind \"$kind\", use bitcore, blockcypher, dogechain, haskoin or 3xpl");
            }
            $total = Amounts::cmp($pending, '0') > 0 ? M::str(M::add(M::of($confirmed), M::of($pending))) : $confirmed;
            return new Seen($total, $confirmed);
        });
    }

    private static function decimalUnits(mixed $text, int $decimals): string
    {
        $value = trim((string) $text);
        $negative = str_starts_with($value, '-');
        [$whole, $fraction] = array_pad(explode('.', ltrim($value, '-+'), 2), 2, '');
        $units = ltrim(($whole === '' ? '0' : $whole) . substr(str_pad($fraction, $decimals, '0'), 0, $decimals), '0');
        $units = $units === '' ? '0' : $units;
        return $negative && $units !== '0' ? "-$units" : $units;
    }

    private function solana(array $chain, array $coin, string $address, ?string $memo, int $since, ?string $reference): Seen
    {
        $account = $coin['contract'] !== '' ? Solana::tokenAccount($address, $coin['contract']) : $address;
        $signatures = $this->cached("sol-sigs:$account", fn () => $this->each($chain, fn (string $url) => $this->rpc($url, 'getSignaturesForAddress', [$account, ['limit' => 100, 'commitment' => 'confirmed']])));
        $total = '0';
        $confirmed = '0';
        $txids = [];
        foreach ($signatures as $item) {
            $signature = $item['signature'];
            $when = $item['blockTime'] ?? null;
            if (in_array($signature, $txids, true) || ($item['err'] ?? null) !== null || ($when !== null && $when < $since - 300)) {
                continue;
            }
            $tx = $this->solanaTx($chain, $signature);
            if (!$tx || ($tx['meta']['err'] ?? null) !== null || !self::solanaMatches($tx, $reference, $memo)) {
                continue;
            }
            $value = self::solanaReceived($tx, $address, $coin);
            if (Amounts::cmp($value, '0') <= 0) {
                continue;
            }
            $total = M::str(M::add(M::of($total), M::of($value)));
            if (($item['confirmationStatus'] ?? '') === 'finalized') {
                $confirmed = M::str(M::add(M::of($confirmed), M::of($value)));
            }
            $txids[] = $signature;
        }
        return new Seen($total, $confirmed, $txids);
    }

    private function solanaTx(array $chain, string $signature): ?array
    {
        if (array_key_exists($signature, $this->solanaTxs)) {
            return $this->solanaTxs[$signature];
        }
        $tx = $this->each($chain, fn (string $url) => $this->rpc($url, 'getTransaction', [$signature, ['encoding' => 'jsonParsed', 'maxSupportedTransactionVersion' => 1, 'commitment' => 'confirmed']]));
        if ($tx) {
            if (count($this->solanaTxs) >= self::SOLANA_TX_CACHE) {
                array_shift($this->solanaTxs);
            }
            $this->solanaTxs[$signature] = $tx;
        }
        return $tx ?: null;
    }

    private static function solanaKeys(array $tx): array
    {
        return array_map(fn ($k) => is_array($k) ? ($k['pubkey'] ?? '') : (string) $k, $tx['transaction']['message']['accountKeys'] ?? []);
    }

    public static function solanaMatches(array $tx, ?string $reference, ?string $memo): bool
    {
        if ($reference && in_array($reference, self::solanaKeys($tx), true)) {
            return true;
        }
        if (!$memo) {
            return false;
        }
        $instructions = $tx['transaction']['message']['instructions'] ?? [];
        foreach ($tx['meta']['innerInstructions'] ?? [] as $group) {
            $instructions = array_merge($instructions, $group['instructions'] ?? []);
        }
        foreach ($instructions as $instruction) {
            $parsed = $instruction['parsed'] ?? null;
            if (($instruction['program'] ?? '') === 'spl-memo' && is_string($parsed) && self::memoMatches($parsed, $memo)) {
                return true;
            }
        }
        return false;
    }

    public static function solanaReceived(array $tx, string $owner, array $coin): string
    {
        $meta = $tx['meta'] ?? [];
        if ($coin['contract'] === '') {
            $i = array_search($owner, self::solanaKeys($tx), true);
            return $i === false ? '0' : M::str(M::sub(M::of((string) $meta['postBalances'][$i]), M::of((string) $meta['preBalances'][$i])));
        }
        $balances = function (string $name) use ($meta, $coin, $owner): array {
            $out = [];
            foreach ($meta[$name] ?? [] as $b) {
                if (($b['mint'] ?? '') === $coin['contract'] && ($b['owner'] ?? '') === $owner && ($b['programId'] ?? self::SOLANA_TOKEN_PROGRAM) === self::SOLANA_TOKEN_PROGRAM) {
                    $out[$b['accountIndex']] = (string) ($b['uiTokenAmount']['amount'] ?? '0');
                }
            }
            return $out;
        };
        $before = $balances('preTokenBalances');
        $total = M::of(0);
        foreach ($balances('postTokenBalances') as $i => $amount) {
            $total = M::add($total, M::sub(M::of($amount), M::of($before[$i] ?? '0')));
        }
        return M::str($total);
    }

    private function rpc(string $url, string $method, array $params): mixed
    {
        $data = ($this->json)($url, ['jsonrpc' => '2.0', 'id' => 1, 'method' => $method, 'params' => $params]);
        if (!is_array($data) || isset($data['error']) || !array_key_exists('result', $data)) {
            throw new ChainError("$method: " . json_encode(is_array($data) ? ($data['error'] ?? $data) : $data));
        }
        return $data['result'];
    }

    private static function hexToDec(string $hex): string
    {
        return M::str(M::fromHex(preg_replace('/^0x/i', '', $hex)));
    }

    private static function min(string $a, string $b): string
    {
        return Amounts::cmp($a, $b) < 0 ? $a : $b;
    }

    private function evm(array $chain, array $coin, string $address): Seen
    {
        return $this->each($chain, function (string $url) use ($chain, $coin, $address): Seen {
            $balance = function (string $block) use ($url, $coin, $address): string {
                if ($coin['contract'] !== '') {
                    $call = ['to' => $coin['contract'], 'data' => '0x70a08231' . str_pad(strtolower(substr($address, 2)), 64, '0', STR_PAD_LEFT)];
                    return self::hexToDec($this->rpc($url, 'eth_call', [$call, $block]));
                }
                return self::hexToDec($this->rpc($url, 'eth_getBalance', [$address, $block]));
            };
            $total = $balance('latest');
            if ($chain['confirm_tag'] !== '') {
                $confirmed = $balance($chain['confirm_tag']);
            } else {
                $latest = (int) self::hexToDec($this->rpc($url, 'eth_blockNumber', []));
                $confirmed = $balance('0x' . dechex($latest - max((int) $chain['confirmations'], 1) + 1));
            }
            return new Seen($total, self::min($total, $confirmed));
        });
    }

    private function tron(array $chain, array $coin, string $address): Seen
    {
        return $this->each($chain, function (string $base) use ($chain, $coin, $address): Seen {
            $headers = $this->headers($chain, $base);
            $balance = function (string $api) use ($base, $coin, $address, $headers): string {
                if ($coin['contract'] === '') {
                    $data = ($this->json)("$base/$api/getaccount", ['address' => $address, 'visible' => true], $headers);
                    return (string) ($data['balance'] ?? '0');
                }
                $call = [
                    'owner_address' => $address,
                    'contract_address' => $coin['contract'],
                    'function_selector' => 'balanceOf(address)',
                    'parameter' => str_pad(bin2hex(substr(Crypto::b58decodeCheck($address), 1)), 64, '0', STR_PAD_LEFT),
                    'visible' => true,
                ];
                $data = ($this->json)("$base/$api/triggerconstantcontract", $call, $headers);
                if (empty($data['result']['result']) || empty($data['constant_result'])) {
                    throw new ChainError("$api: " . json_encode($data));
                }
                return self::hexToDec($data['constant_result'][0] ?: '0');
            };
            $total = $balance('wallet');
            $confirmed = $balance('walletsolidity');
            return new Seen($total, self::min($total, $confirmed));
        });
    }

    private function tonTransactions(array $chain, string $account): array
    {
        return $this->each($chain, function (string $base) use ($chain, $account): array {
            $query = http_build_query(['account' => $account, 'limit' => 256, 'sort' => 'desc', 'start_utime' => $this->now() - self::TON_LOOKBACK]);
            return ($this->json)("$base/transactions?$query", null, $this->headers($chain, $base))['transactions'];
        });
    }

    private static function finalized(array $tx): bool
    {
        return ($tx['finality'] ?? 'finalized') === 'finalized' && empty($tx['emulated']);
    }

    private function ton(array $chain, string $address, ?string $memo, int $since): Seen
    {
        $txs = $this->cached("ton:$address", fn () => $this->tonTransactions($chain, $address));
        $seen = new Seen();
        foreach ($txs as $tx) {
            $msg = $tx['in_msg'] ?? [];
            $decoded = $msg['message_content']['decoded'] ?? [];
            if (
                ($tx['now'] ?? 0) < $since - 300
                || empty($msg['source'])
                || !empty($msg['bounced'])
                || (!empty($msg['bounce']) && !empty($tx['description']['aborted']))
                || ($decoded['@type'] ?? '') !== 'text_comment'
                || !self::memoMatches($decoded['comment'] ?? '', $memo)
            ) {
                continue;
            }
            $value = (string) ($msg['value'] ?? '0');
            $seen->total = M::str(M::add(M::of($seen->total), M::of($value)));
            if (self::finalized($tx)) {
                $seen->confirmed = M::str(M::add(M::of($seen->confirmed), M::of($value)));
            }
            $seen->txids[] = $tx['hash'];
        }
        return $seen;
    }

    private function jettonWallet(array $chain, string $owner, string $master): ?string
    {
        $key = "jetton-wallet:$owner:$master";
        if (isset($this->cache[$key])) {
            return $this->cache[$key][1];
        }
        $ownerRaw = strtolower(Keys::tonRaw($owner));
        $masterRaw = strtolower(Keys::tonRaw($master));
        $wallet = $this->each($chain, function (string $base) use ($chain, $owner, $master, $ownerRaw, $masterRaw): ?string {
            $headers = $this->headers($chain, $base);
            $masters = ($this->json)("$base/jetton/masters?" . http_build_query(['address' => $master]), null, $headers);
            $codeHash = null;
            foreach ($masters['jetton_masters'] ?? [] as $m) {
                if (strtolower((string) ($m['address'] ?? '')) === $masterRaw) {
                    $codeHash = $m['jetton_wallet_code_hash'] ?? null;
                }
            }
            if (!$codeHash) {
                throw new ChainError('the jetton master is unknown to the indexer');
            }
            $query = http_build_query(['owner_address' => $owner, 'jetton_address' => $master, 'limit' => 10]);
            $found = [];
            foreach (($this->json)("$base/jetton/wallets?$query", null, $headers)['jetton_wallets'] ?? [] as $w) {
                if (strtolower((string) ($w['jetton'] ?? '')) === $masterRaw && strtolower((string) ($w['owner'] ?? '')) === $ownerRaw && ($w['code_hash'] ?? null) === $codeHash) {
                    $found[] = $w['address'];
                }
            }
            if (count($found) > 1) {
                throw new ChainError('more than one jetton wallet claims this owner');
            }
            return $found[0] ?? null;
        });
        if ($wallet !== null) {
            $this->cache[$key] = [$this->now(), $wallet];
        }
        return $wallet;
    }

    private static function comment(mixed $payload): string
    {
        if (is_array($payload)) {
            if (($payload['@type'] ?? null) === 'text_comment') {
                return (string) ($payload['text'] ?? $payload['comment'] ?? '');
            }
            foreach ($payload as $value) {
                $found = self::comment($value);
                if ($found !== '') {
                    return $found;
                }
            }
        }
        return '';
    }

    private function tonJetton(array $chain, array $coin, string $address, ?string $memo, int $since): Seen
    {
        $wallet = $this->jettonWallet($chain, $address, $coin['contract']);
        if ($wallet === null) {
            return new Seen();
        }
        $txs = $this->cached("ton:$wallet", fn () => $this->tonTransactions($chain, $wallet));
        $seen = new Seen();
        foreach ($txs as $tx) {
            $msg = $tx['in_msg'] ?? [];
            $decoded = $msg['message_content']['decoded'] ?? [];
            $description = $tx['description'] ?? [];
            if (
                ($tx['now'] ?? 0) < $since - 300
                || strtolower((string) ($msg['opcode'] ?? '')) !== self::INTERNAL_TRANSFER
                || ($decoded['@type'] ?? '') !== 'jetton_internal_transfer'
                || !empty($msg['bounced'])
                || !empty($description['aborted'])
                || empty($description['compute_ph']['success'])
                || !self::memoMatches(self::comment($decoded['forward_payload'] ?? null), $memo)
            ) {
                continue;
            }
            $amount = $decoded['amount'] ?? '0';
            $value = (string) (is_array($amount) ? ($amount['value'] ?? '0') : $amount);
            $seen->total = M::str(M::add(M::of($seen->total), M::of($value)));
            if (self::finalized($tx)) {
                $seen->confirmed = M::str(M::add(M::of($seen->confirmed), M::of($value)));
            }
            $seen->txids[] = $tx['hash'];
        }
        return $seen;
    }
}
