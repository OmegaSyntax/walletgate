<?php

declare(strict_types=1);

require __DIR__ . '/../autoload.php';

use Walletgate\AccountKey;
use Walletgate\Amounts;
use Walletgate\BigMath;
use Walletgate\ChainError;
use Walletgate\Chains;
use Walletgate\ConfigError;
use Walletgate\Crypto;
use Walletgate\Gateway;
use Walletgate\Keys;
use Walletgate\LimitError;
use Walletgate\MemoryStore;
use Walletgate\OrderError;
use Walletgate\PdoStore;
use Walletgate\Readers;
use Walletgate\Seen;
use Walletgate\Store;
use Walletgate\TagTaken;
use Walletgate\TonAddress;

if (in_array('--bcmath', $argv, true)) {
    BigMath::useGmp(false);
} elseif (in_array('--gmp', $argv, true)) {
    BigMath::useGmp(true);
}
$GLOBALS['passed'] = 0;
$GLOBALS['failed'] = [];
$filter = null;
foreach ($argv as $arg) {
    if (str_starts_with($arg, '--filter=')) {
        $filter = substr($arg, 9);
    }
}

function check(bool $ok, string $what): void
{
    if ($ok) {
        $GLOBALS['passed']++;
    } else {
        $GLOBALS['failed'][] = $what;
        fwrite(STDERR, "FAIL: $what\n");
    }
}

function same(mixed $got, mixed $want, string $what): void
{
    check($got === $want, $what . ($got === $want ? '' : ' (got ' . json_encode($got) . ', want ' . json_encode($want) . ')'));
}

function throws(callable $fn, string $class, string $what, string $contains = ''): void
{
    try {
        $fn();
        check(false, "$what: no exception");
    } catch (\Throwable $e) {
        check($e instanceof $class && ($contains === '' || str_contains($e->getMessage(), $contains)), "$what: " . get_class($e) . ' ' . $e->getMessage());
    }
}

function run_test(string $name, callable $fn): void
{
    global $filter;
    if ($filter !== null && !str_contains($name, $filter)) {
        return;
    }
    try {
        $fn();
    } catch (\Throwable $e) {
        check(false, "$name crashed: " . get_class($e) . ' ' . $e->getMessage() . ' at ' . $e->getFile() . ':' . $e->getLine());
    }
}

const TON_ADDRESS = 'UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY';
$V = Keys::vectors();
$KEYS = [];
foreach ($V['keys'] as $k) {
    $KEYS[$k['family'] . ':' . $k['kind']] = $k['key'];
}
define('EVM_KEY', $KEYS['evm:evm']);
define('TRON_KEY', $KEYS['tron:tron']);
define('BTC_KEY', $KEYS['btc:p2wpkh']);

final class FakeReader implements Walletgate\ChainReader
{
    public Seen $seen;
    public array $funded = [];
    public bool $fail = false;
    public array $calls = [];
    public array $references = [];

    public function __construct()
    {
        $this->seen = new Seen();
    }

    public function read(array $chain, array $coin, string $address, ?string $memo = null, int $since = 0, ?string $reference = null): Seen
    {
        $this->calls[] = $address;
        $this->references[] = $reference;
        if ($this->fail) {
            throw new RuntimeException('endpoint down');
        }
        if (in_array($address, $this->funded, true)) {
            return new Seen('5', '5');
        }
        return new Seen($this->seen->total, $this->seen->confirmed, $this->seen->txids);
    }
}

final class FixedRates implements Walletgate\PriceSource
{
    public function usd(array $coin): string
    {
        return '2';
    }
}

final class Clock
{
    public int $now = 1000000;
}

function gateway(FakeReader $reader, Clock $clock, array $extra = []): Gateway
{
    return new Gateway(array_merge([
        'keys' => ['evm' => EVM_KEY, 'tron' => TRON_KEY, 'btc' => BTC_KEY],
        'addresses' => ['ton' => TON_ADDRESS],
        'store' => new MemoryStore(),
        'readers' => $reader,
        'rates' => new FixedRates(),
        'clock' => fn () => $clock->now,
        'logger' => fn ($m) => null,
    ], $extra));
}

function race_worker(string $db, string $ids, string $log): void
{
    $reader = new FakeReader();
    $reader->seen = new Seen('4000000000000000000', '4000000000000000000');
    $gateway = new Gateway(['keys' => ['evm' => EVM_KEY], 'store' => 'sqlite:' . $db, 'readers' => $reader, 'rates' => new FixedRates(),
        'logger' => fn ($m) => null, 'on_paid' => fn ($o) => file_put_contents($log, $o['id'] . "\n", FILE_APPEND | LOCK_EX)]);
    foreach (explode(',', $ids) as $id) {
        $gateway->process($id);
    }
}

if (($argv[1] ?? '') === '--race-worker') {
    race_worker($argv[2], $argv[3], $argv[4]);
    exit(0);
}

$ERRORS = ['private' => 'PRIVATE', 'checksum' => 'checksum', 'prefix' => 'prefix', 'type' => 'address type', 'phrase' => 'recovery phrase',
    'testnet' => 'testnet', 'length' => 'characters', 'workchain' => 'workchain'];

run_test('packaged data matches spec', function () {
    $spec = dirname(__DIR__, 2) . '/spec';
    if (is_dir($spec)) {
        foreach (['chains.json', 'vectors.json'] as $name) {
            check(file_get_contents(Chains::dataDir() . "/$name") === file_get_contents("$spec/$name"), "run python spec/sync.py ($name)");
        }
    }
});

run_test('hashes', function () use ($V) {
    foreach ($V['hashes'] as $item) {
        $data = hex2bin($item['hex']);
        $got = match ($item['fn']) {
            'keccak256' => Crypto::keccak256($data),
            'ripemd160' => Crypto::ripemd160($data),
            default => Crypto::hash160($data),
        };
        same(bin2hex($got), $item['out'], "{$item['fn']} of " . strlen($data) . ' bytes');
    }
});

run_test('addresses', function () use ($V) {
    foreach ($V['keys'] as $item) {
        $account = new AccountKey($item['key'], $item['family']);
        same($account->kind, $item['kind'], 'kind');
        same($account->id, $item['account_id'], 'account id');
        foreach ($item['addresses'] as $index => $address) {
            same($account->address((int) $index), $address, "{$item['family']} {$item['kind']} #$index");
        }
    }
});

run_test('bad keys', function () use ($V, $ERRORS) {
    foreach ($V['bad_keys'] as $item) {
        throws(fn () => new AccountKey($item['key'], $item['family']), InvalidArgumentException::class, "bad key {$item['error']}", $ERRORS[$item['error']]);
    }
    foreach ($V['same_account_id'] as $item) {
        same(count(array_unique(array_map(fn ($k) => (new AccountKey($k, $item['family']))->id, $item['keys']))), 1, 'same account id');
    }
});

run_test('ton', function () use ($V, $ERRORS) {
    foreach ($V['ton']['forms'] as $item) {
        same(Keys::tonRaw($item['friendly']), $item['raw'], 'ton raw');
    }
    foreach ($V['ton']['accounts'] as $item) {
        same((new TonAddress($item['input']))->friendly, $item['show'], 'ton show');
    }
    foreach ($V['ton']['bad'] as $item) {
        throws(fn () => new TonAddress($item['input']), InvalidArgumentException::class, "ton bad {$item['error']}", $ERRORS[$item['error']]);
    }
    Keys::selftest();
    check(true, 'selftest');
});

run_test('amounts', function () use ($V) {
    foreach ($V['amounts'] as $item) {
        same(Amounts::orderAmount($item['usd'], $item['rate'], $item['places'], $item['decimals']), [$item['amount'], $item['units']], 'amount ' . json_encode($item));
    }
    foreach ($V['enough'] as $item) {
        same(Amounts::enough($item['units'], Amounts::toleranceBp($item['tolerance'])), $item['enough'], 'enough');
    }
    foreach ($V['remaining'] as $item) {
        same(Amounts::remaining($item['units'], $item['received'], $item['decimals'], $item['places']), $item['remaining'], 'remaining');
    }
    foreach ($V['display'] as $item) {
        same(Amounts::display($item['units'], $item['decimals']), $item['amount'], 'display');
    }
    foreach ($V['memo_match'] as $item) {
        same(Readers::memoMatches($item['comment'], $item['memo']), $item['match'], 'memo ' . json_encode($item));
    }
});

run_test('lifecycle scenarios', function () use ($V) {
    $life = $V['lifecycle'];
    $coinFor = ['1A' => 'usdtpol', '1B' => 'usdtton', '0A' => 'trx', '0B' => 'ton'];
    foreach (['A', 'B'] as $model) {
        foreach ($life['scenarios'] as $scenario) {
            $reader = new FakeReader();
            $clock = new Clock();
            $gateway = gateway($reader, $clock, ['order_minutes' => $life['order_minutes'], 'tolerance_percent' => $life['tolerance']]);
            $events = [];
            $mode = $scenario['handler'] ?? 'ok';
            $gateway->onPaid(function () use (&$events, &$mode) {
                $events[] = 'paid';
                if ($mode === 'fail') {
                    throw new RuntimeException('delivery failed');
                }
            });
            foreach (['detected', 'partial', 'expired', 'review'] as $name) {
                $gateway->on($name, function () use (&$events, $name) {
                    $events[] = $name;
                });
            }
            $start = $clock->now;
            $order = $gateway->createOrder(4, $coinFor[(($scenario['stable'] ?? true) ? '1' : '0') . $model], '', 'c1');
            $gateway->store->update($order['id'], ['units' => $life['units'], 'amount' => '4.00']);
            foreach ($scenario['steps'] as $step) {
                $clock->now = $start + $step['t'];
                $events = [];
                if (isset($step['handler'])) {
                    $mode = $step['handler'];
                }
                $action = $step['action'] ?? 'check';
                $where = "{$scenario['name']} (model $model) at t={$step['t']}";
                if ($action === 'check') {
                    $reader->seen = new Seen($step['total'], $step['confirmed']);
                    $gateway->process($order['id']);
                } elseif ($action === 'cancel') {
                    same($gateway->cancelOrder($order['id'], 'c1'), $step['result'], "$where cancel");
                } elseif ($action === 'approve') {
                    same($gateway->approve($order['id']) !== null, $step['result'] ?? true, "$where approve");
                } elseif ($action === 'reject') {
                    same($gateway->reject($order['id']) !== null, $step['result'] ?? true, "$where reject");
                }
                $view = $gateway->getOrder($order['id']);
                same($view['status'], $step['status'], "$where status");
                same($events, $step['events'], "$where events");
                if (array_key_exists('late', $step)) {
                    same($view['late'], $step['late'], "$where late");
                }
                if (isset($step['remaining'])) {
                    same($view['remaining'], $step['remaining'], "$where remaining");
                }
            }
        }
    }
});

run_test('order fields', function () {
    $gateway = gateway(new FakeReader(), new Clock());
    $order = $gateway->createOrder(usd: '4', coin: 'usdtbep', ref: 'user42:month', customerId: 42);
    same([$order['amount'], $order['units'], $order['index'], $order['memo'], $order['customer_id']], ['4.00', '4000000000000000000', 1, null, '42'], 'bsc order');
    same($order['explorer_url'], "https://bscscan.com/address/{$order['address']}", 'explorer');
    same($order['payment_uri'], "ethereum:0x55d398326f99059fF775485246999027B3197955@56/transfer?address={$order['address']}&uint256=4000000000000000000", 'evm token uri');
    $bnb = $gateway->createOrder(4, 'bnb', '', 46);
    same($bnb['payment_uri'], "ethereum:{$bnb['address']}@56?value={$bnb['units']}", 'evm native uri');
    $ton = $gateway->createOrder(4, 'ton', '', 43);
    same([$ton['memo_kind'], strlen($ton['memo']), $ton['amount']], ['comment', 8, '2.000'], 'ton order');
    same($ton['payment_uri'], 'ton://transfer/' . TON_ADDRESS . "?amount=2000000000&text={$ton['memo']}", 'ton uri');
    $jetton = $gateway->createOrder(4, 'usdtton', '', 44);
    check(str_contains($jetton['wallet_url'], 'jetton=EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs'), 'jetton link');
    $btc = $gateway->createOrder(4, 'btc', '', 45);
    same($btc['payment_uri'], "bitcoin:{$btc['address']}?amount={$btc['amount']}", 'btc uri');
    check(str_starts_with($btc['address'], 'bc1q'), 'btc address');
});

run_test('fresh addresses, dead chains', function () {
    $reader = new FakeReader();
    $gateway = gateway($reader, new Clock());
    $reader->funded = [$gateway->accounts['evm']->address(1), $gateway->accounts['evm']->address(2)];
    same($gateway->createOrder(4, 'usdtbep')['index'], 3, 'skips funded');
    $reader->fail = true;
    throws(fn () => $gateway->createOrder(4, 'usdtbep'), ChainError::class, 'dead chain refuses');
    check((bool) $gateway->createOrder(4, 'ton')['memo'], 'tag chain still works');
});

run_test('customer rules', function () {
    $clock = new Clock();
    $gateway = gateway(new FakeReader(), $clock);
    $first = $gateway->createOrder(4, 'usdtbep', 'a', 'u');
    same($gateway->createOrder(4, 'usdtbep', 'a', 'u')['id'], $first['id'], 'reuse');
    $second = $gateway->createOrder(4, 'usdcbep', 'a', 'u');
    check($second['id'] !== $first['id'], 'new coin new order');
    same($gateway->getOrder($first['id'])['status'], 'cancelled', 'old cancelled');
    for ($i = 0; $i < 8; $i++) {
        $gateway->createOrder(4, $i % 2 ? 'usdtpol' : 'usdcpol', '', 'u');
    }
    throws(fn () => $gateway->createOrder(4, 'usdtbep', '', 'u'), LimitError::class, 'daily limit');
    $clock->now += 86401;
    $gateway->createOrder(4, 'usdtbep', '', 'u');
    check(true, 'limit resets');
});

run_test('untrusted input', function () {
    $gateway = gateway(new FakeReader(), new Clock());
    foreach ([0, -1, 'abc', '1e9', 'nan', null, [], 1.5e9] as $usd) {
        throws(fn () => $gateway->createOrder($usd, 'usdtbep'), OrderError::class, 'usd ' . json_encode($usd));
    }
    foreach (['nope', '../usdtbep', null, 5, []] as $coin) {
        throws(fn () => $gateway->createOrder(4, $coin), OrderError::class, 'coin ' . json_encode($coin));
    }
    throws(fn () => $gateway->createOrder(4, 'usdtbep', str_repeat('x', 300)), OrderError::class, 'long ref');
    foreach (['', 'zz', '../../etc', null, 5, str_repeat('0', 25), str_repeat('0', 24) . "\n"] as $bad) {
        same($gateway->getOrder($bad), null, 'bad id ' . json_encode($bad));
        same($gateway->checkOrder($bad), null, 'bad id check');
    }
});

run_test('throttle, cancel, check errors', function () {
    $reader = new FakeReader();
    $clock = new Clock();
    $gateway = gateway($reader, $clock);
    $order = $gateway->createOrder(4, 'ton', '', 'me');
    $reader->calls = [];
    $gateway->checkOrder($order['id']);
    $gateway->checkOrder($order['id']);
    same(count($reader->calls), 1, 'throttled');
    $clock->now += 10;
    $reader->fail = true;
    $view = $gateway->checkOrder($order['id']);
    check($view['status'] === 'waiting' && str_contains($view['check_error'], 'endpoint down'), 'check error reported');
    same($gateway->cancelOrder($order['id'], 'you'), false, 'not yours');
    same($gateway->cancelOrder($order['id'], 'me'), true, 'cancel');
    same($gateway->cancelOrder($order['id'], 'me'), false, 'cancel twice');
});

run_test('checkDue lapsed every tenth pass', function () {
    $reader = new FakeReader();
    $clock = new Clock();
    $gateway = gateway($reader, $clock);
    $order = $gateway->createOrder(4, 'usdtton');
    $clock->now += 7201;
    $gateway->checkDue();
    same($gateway->getOrder($order['id'])['status'], 'expired', 'expired');
    $reader->seen = new Seen('4000000', '4000000');
    for ($i = 0; $i < 9; $i++) {
        $gateway->checkDue();
    }
    same($gateway->getOrder($order['id'])['status'], 'expired', 'not yet');
    $gateway->checkDue();
    same($gateway->getOrder($order['id'])['status'], 'done', 'late payment picked up');
});

run_test('config, env, selfCheck, exportPaid', function () {
    throws(fn () => new Gateway(['keys' => ['evm' => 'xprv9s21ZrQH143K3QTDL4LXw2F7HEK3wJUD2nW2nRk4stbPy6cq3jPPqjiChkVvvNKmPGJxWUtg6LnF5kejMRNNU3TGtRBeJgk33yuGBxrMPHi'], 'store' => 'memory:']), ConfigError::class, 'private key', 'WALLETGATE_EVM_KEY');
    throws(fn () => new Gateway(['keys' => ['evm' => EVM_KEY], 'chains' => 'bsc nochain', 'coins' => 'usdtbep fake', 'store' => 'memory:']), ConfigError::class, 'unknown names', 'nochain');
    throws(fn () => new Gateway(['addresses' => ['ton' => 'EQAPFyIwffTZLTX-3G6NWyiPMCPclwOtdus0vgD_xs32eUKA'], 'store' => 'memory:']), ConfigError::class, 'bad ton');
    $g = gateway(new FakeReader(), new Clock(), ['chains' => 'ton bsc', 'coins' => 'usdtbep ton usdtpol']);
    same(array_column($g->listChains(), 'chain'), ['ton', 'bsc'], 'chain order');
    $env = ['WALLETGATE_EVM_KEY' => EVM_KEY, 'WALLETGATE_TRON_KEY' => TRON_KEY, 'WALLETGATE_TON_ADDRESS' => TON_ADDRESS, 'WALLETGATE_CHAINS' => 'bsc,tron',
        'WALLETGATE_ORDER_MINUTES' => '30', 'WALLETGATE_TOLERANCE_PERCENT' => '0.5', 'WALLETGATE_BSC_API' => 'https://a.example https://b.example',
        'WALLETGATE_BSC_CONFIRMATIONS' => '20', 'WALLETGATE_TRONGRID_API_KEY' => 'k', 'WALLETGATE_STORE' => 'memory:'];
    $e = Gateway::fromEnv($env, ['logger' => fn ($m) => null]);
    same([array_keys($e->chains), $e->orderMinutes, $e->toleranceBp], [['bsc', 'tron'], 30, 50], 'from env');
    same([$e->chains['bsc']['endpoints'], $e->chains['bsc']['confirmations'], $e->chains['tron']['endpoints'][0]],
        [['https://a.example', 'https://b.example'], 20, 'https://api.trongrid.io'], 'env overrides');
    $reader = new FakeReader();
    $g = gateway($reader, new Clock());
    $rows = array_column($g->selfCheck(), 'address', 'family');
    same([$rows['evm'], $rows['tron'], $rows['btc'], $rows['ton']], ['0x9858EfFD232B4033E47d90003D41EC34EcaEda94', 'TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH', 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', TON_ADDRESS], 'self check');
    $paid = $g->createOrder(4, 'usdtbep');
    $g->createOrder(4, 'usdtbep');
    $reader->seen = new Seen('4000000000000000000', '4000000000000000000');
    $g->process($paid['id']);
    same($g->exportPaid('bsc'), [['order_id' => $paid['id'], 'index' => $paid['index'], 'address' => $paid['address'], 'coin' => 'usdtbep',
        'status' => 'done', 'received' => '4000000000000000000', 'account' => $paid['account']]], 'export paid');
});

run_test('readers', function () {
    $routes = [];
    $calls = [];
    $json = function (string $url, mixed $body = null, array $headers = []) use (&$routes, &$calls) {
        $calls[] = [$url, $body, $headers];
        foreach ($routes as $key => $value) {
            if (str_contains($url, $key)) {
                $result = is_callable($value) ? $value($url, $body) : $value;
                if ($result instanceof Throwable) {
                    throw $result;
                }
                return $result;
            }
        }
        throw new RuntimeException("unexpected $url");
    };
    $text = fn (string $url) => (string) $json($url);
    $readers = fn (array $keys = []) => new Readers($keys, $json, $text, fn () => 2000000000, fn ($m) => null);
    $chains = Chains::chains();
    $coins = Chains::coins();
    $addr = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';

    $routes = ['bsc-dataseed' => fn ($u, $b) => $b['method'] === 'eth_blockNumber' ? ['result' => '0x3e8'] : ['result' => $b['params'][1] === 'latest' ? '0x7' : '0x5']];
    $seen = $readers()->read($chains['bsc'], $coins['usdtbep'], $addr);
    same([$seen->total, $seen->confirmed], ['7', '5'], 'evm');
    check((bool) array_filter($calls, fn ($c) => ($c[1]['params'][1] ?? null) === '0x' . dechex(1000 - 15 + 1)), 'evm block at confirmations');

    $routes = ['base-rpc.publicnode.com' => new RuntimeException('down'), 'mainnet.base.org' => fn ($u, $b) => ['result' => $b['params'][1] === 'latest' ? '0x9' : '0x4']];
    $seen = $readers()->read(array_merge($chains['base'], ['confirm_tag' => 'safe']), $coins['ethbase'], $addr);
    same([$seen->total, $seen->confirmed], ['9', '4'], 'evm fallback + tag');

    $routes = ['/address/bc1qx/txs' => [
        ['txid' => 'a', 'vout' => [['scriptpubkey_address' => 'bc1qx', 'value' => 1000]], 'status' => ['confirmed' => true, 'block_height' => 100]],
        ['txid' => 'b', 'vout' => [['scriptpubkey_address' => 'bc1qx', 'value' => 500], ['scriptpubkey_address' => 'o', 'value' => 9]], 'status' => ['confirmed' => false]],
        ['txid' => 'c', 'vout' => [['scriptpubkey_address' => 'o', 'value' => 7]], 'status' => ['confirmed' => true, 'block_height' => 99]],
    ], '/blocks/tip/height' => 100];
    $seen = $readers()->read($chains['btc'], $coins['btc'], 'bc1qx');
    same([$seen->total, $seen->confirmed, $seen->txids], ['1500', '1000', ['a', 'b']], 'esplora');

    $calls = [];
    $routes = [
        'triggerconstantcontract' => fn ($u, $b) => ['result' => ['result' => true], 'constant_result' => [str_pad(dechex(str_contains($u, '/wallet/') ? 30 : 20), 64, '0', STR_PAD_LEFT)]],
        '/wallet/getaccount' => ['balance' => 70],
        '/walletsolidity/getaccount' => [],
    ];
    $seen = $readers(['trongrid' => 'secret'])->read($chains['tron'], $coins['usdttrc'], 'TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH');
    same([$seen->total, $seen->confirmed], ['30', '20'], 'tron usdt');
    $seen = $readers(['trongrid' => 'secret'])->read(array_merge($chains['tron'], ['endpoints' => ['https://api.trongrid.io']]), $coins['trx'], 'TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH');
    same([$seen->total, $seen->confirmed], ['70', '0'], 'tron trx');
    same(end($calls)[2], ['TRON-PRO-API-KEY' => 'secret'], 'trongrid key header');
    same($calls[0][2], [], 'no key for publicnode');

    $tx = fn ($hash, $comment, $value, $extra = []) => array_replace_recursive([
        'hash' => $hash, 'now' => 2000000000, 'finality' => 'finalized', 'emulated' => false, 'description' => ['aborted' => false],
        'in_msg' => ['source' => '0:AA', 'value' => (string) $value, 'bounced' => false, 'bounce' => false, 'message_content' => ['decoded' => ['@type' => 'text_comment', 'comment' => $comment]]],
    ], $extra);
    $calls = [];
    $routes = ['/transactions?' => ['transactions' => [
        $tx('ok', '#12345678', 2000000000),
        $tx('spam', '12345678', 1),
        $tx('pending', '12345678', 5, ['finality' => 'pending']),
        $tx('other', '87654321', 9000000000),
        $tx('bounced', '12345678', 9, ['in_msg' => ['bounced' => true]]),
        $tx('bounced back', '12345678', 9, ['in_msg' => ['bounce' => true], 'description' => ['aborted' => true]]),
        $tx('outgoing', '12345678', 9, ['in_msg' => ['source' => null]]),
        $tx('old', '12345678', 9, ['now' => 1000000000]),
        $tx('binary', '12345678', 9, ['in_msg' => ['message_content' => ['decoded' => ['@type' => 'binary_comment']]]]),
    ]]];
    $r = $readers();
    $seen = $r->read($chains['ton'], $coins['ton'], TON_ADDRESS, '12345678', 1999999000);
    same([$seen->total, $seen->confirmed, $seen->txids], ['2000000006', '2000000001', ['ok', 'spam', 'pending']], 'ton');
    $r->read($chains['ton'], $coins['ton'], TON_ADDRESS, '87654321', 0);
    same(count($calls), 1, 'ton cache');

    $jw = '0:6EFB0BD604FA338AD3293BDC43BE2D7F9DF0B89DE6F08FCD5FEB99849DA6A9D9';
    $master = '0:B113A994B5024A16719F69139328EB759596C38A25F59028B146FECDC3621DFE';
    $owner = '0:335996BA9CCE6625EBFDD7019CED50927C1A08B1846A289A55EFC37C01D77DF9';
    $jt = fn ($hash, $comment, $amount, $opcode = '0x178d4519', $aborted = false, $success = true) => [
        'hash' => $hash, 'now' => 2000000000, 'finality' => 'finalized', 'emulated' => false,
        'description' => ['aborted' => $aborted, 'compute_ph' => ['success' => $success]],
        'in_msg' => ['source' => '0:BB', 'opcode' => $opcode, 'bounced' => false, 'message_content' => ['decoded' => [
            '@type' => 'jetton_internal_transfer', 'amount' => ['@type' => 'var_uint', 'value' => (string) $amount],
            'forward_payload' => ['@type' => 'second_from_either', 'value' => ['@type' => 'text_comment', 'text' => $comment]]]]],
    ];
    $routes = [
        '/jetton/masters' => ['jetton_masters' => [['address' => $master, 'jetton_wallet_code_hash' => 'GOOD']]],
        '/jetton/wallets' => ['jetton_wallets' => [
            ['address' => $jw, 'owner' => $owner, 'jetton' => $master, 'code_hash' => 'GOOD'],
            ['address' => '0:FAKE', 'owner' => $owner, 'jetton' => $master, 'code_hash' => 'EVIL'],
        ]],
        '/transactions?' => function ($url) use ($jw, $jt) {
            check(str_contains($url, 'account=' . rawurlencode($jw)), 'jetton reads the canonical wallet');
            return ['transactions' => [$jt('ok', '12345678', 4000000), $jt('aborted', '12345678', 9000000, aborted: true),
                $jt('failed', '12345678', 9000000, success: false), $jt('wrong op', '12345678', 9000000, '0x7362d09c'), $jt('other memo', '11111111', 9000000)]];
        },
    ];
    $seen = $readers()->read($chains['ton'], $coins['usdtton'], TON_ADDRESS, '12345678', 0);
    same([$seen->total, $seen->confirmed, $seen->txids], ['4000000', '4000000', ['ok']], 'ton jetton');
});

run_test('new chains', function () use ($V) {
    foreach ($V['solana']['good'] as $text) {
        same((new Walletgate\SolanaAddress($text))->address(), $text, "solana good $text");
    }
    foreach ($V['solana']['bad'] as $item) {
        throws(fn () => new Walletgate\SolanaAddress($item['input']), InvalidArgumentException::class, "solana bad {$item['error']}");
    }
    $key = fn (string $family) => current(array_filter($V['keys'], fn ($k) => $k['family'] === $family))['key'];
    same((new Walletgate\AccountKey($key('doge'), 'doge'))->label, 'Dogecoin', 'doge label');
    same((new Walletgate\AccountKey($key('bch'), 'bch'))->label, 'Bitcoin Cash', 'bch label');

    $routes = [];
    $calls = [];
    $json = function (string $url, mixed $body = null, array $headers = []) use (&$routes, &$calls) {
        $calls[] = [$url, $body];
        foreach ($routes as $k => $value) {
            if (str_contains($url, $k)) {
                $result = is_callable($value) ? $value($url, $body) : $value;
                if ($result instanceof Throwable) {
                    throw $result;
                }
                return $result;
            }
        }
        throw new RuntimeException("unexpected $url");
    };
    $now = 2000000000;
    $readers = fn () => new Readers([], $json, fn ($u) => (string) $json($u), fn () => $now, fn ($m) => null);
    $chains = Chains::chains();
    $coins = Chains::coins();

    $routes = ['bitcore.io/api/DOGE' => new RuntimeException('down'), 'blockcypher.com' => ['balance' => 500, 'unconfirmed_balance' => 250]];
    $seen = $readers()->read($chains['doge'], $coins['doge'], 'D1');
    same([$seen->total, $seen->confirmed], ['750', '500'], 'doge via blockcypher');
    $routes = ['dogechain.info' => ['success' => 1, 'confirmed' => '1.5', 'unconfirmed' => '-0.2']];
    $seen = $readers()->read(array_merge($chains['doge'], ['endpoints' => ['dogechain:https://dogechain.info/api/v1']]), $coins['doge'], 'D1');
    same([$seen->total, $seen->confirmed], ['150000000', '150000000'], 'doge via dogechain');
    $routes = ['bitcore.io/api/BCH' => new RuntimeException('down'), 'haskoin.com' => ['confirmed' => 7, 'unconfirmed' => 3]];
    $seen = $readers()->read($chains['bch'], $coins['bch'], 'qqyx49mu0kkn9ftfj6hje6g2wfer34yfnq5tahq3q6');
    same([$seen->total, $seen->confirmed], ['10', '7'], 'bch via haskoin');
    same(end($calls)[0], 'https://api.haskoin.com/bch/address/bitcoincash:qqyx49mu0kkn9ftfj6hje6g2wfer34yfnq5tahq3q6/balance', 'haskoin gets the prefix');
    $routes = ['3xpl.com' => ['data' => ['balances' => ['zcash-main' => ['zcash' => ['balance' => '12345']]]]]];
    $seen = $readers()->read($chains['zec'], $coins['zec'], 't1');
    same([$seen->total, $seen->confirmed], ['12345', '12345'], 'zec via 3xpl');

    $merchant = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';
    $usdc = $coins['usdcsol']['contract'];
    $reference = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
    $program = Readers::SOLANA_TOKEN_PROGRAM;
    $ata = $V['solana']['usdc_token_account'];
    same(Walletgate\Solana::tokenAccount($merchant, $usdc), $ata, 'solana associated token account');
    $tokenTx = function (int $delta, array $keys = [], ?string $memo = null, ?string $mint = null, mixed $err = null) use ($usdc, $merchant, $program, $ata) {
        $instructions = [['program' => 'spl-token', 'parsed' => ['type' => 'transferChecked']]];
        if ($memo) {
            $instructions[] = ['program' => 'spl-memo', 'parsed' => $memo];
        }
        $balance = fn (int $amount) => [['accountIndex' => 1, 'mint' => $mint ?? $usdc, 'owner' => $merchant, 'programId' => $program, 'uiTokenAmount' => ['amount' => (string) $amount]]];
        return [
            'transaction' => ['message' => ['accountKeys' => array_map(fn ($k) => ['pubkey' => $k], array_merge(['Payer', $ata], $keys)), 'instructions' => $instructions]],
            'meta' => ['err' => $err, 'preTokenBalances' => $balance(1000), 'postTokenBalances' => $balance(1000 + $delta)],
        ];
    };
    $sig = fn (string $s, array $extra = []) => array_merge(['signature' => $s, 'blockTime' => $now, 'err' => null, 'confirmationStatus' => 'finalized'], $extra);
    $signatures = [$ata => [$sig('s1'), $sig('s2', ['blockTime' => null, 'confirmationStatus' => 'confirmed']), $sig('s3'),
        $sig('s4', ['err' => ['InstructionError' => [0, 'x']]]), $sig('s5', ['blockTime' => $now - 10000]), $sig('s6'), $sig('s7')]];
    $txs = [
        's1' => $tokenTx(4000000, [$reference]), 's2' => $tokenTx(1000000, [], 'order 12345678'), 's3' => $tokenTx(9000000, [], '87654321'),
        's4' => $tokenTx(9000000, [$reference]), 's5' => $tokenTx(9000000, [$reference]),
        's6' => $tokenTx(9000000, [$reference], null, 'FakeUSDCmint1111111111111111111111111111111'), 's7' => $tokenTx(-500, [$reference]),
    ];
    $routes = ['solana-rpc.publicnode.com' => function ($url, $body) use (&$signatures, &$txs, $usdc, $merchant, $program) {
        return match ($body['method']) {
            'getSignaturesForAddress' => ['result' => $signatures[$body['params'][0]] ?? []],
            'getTransaction' => ['result' => $txs[$body['params'][0]] ?? null],
        };
    }];
    $calls = [];
    $seen = $readers()->read($chains['solana'], $coins['usdcsol'], $merchant, '12345678', $now - 60, $reference);
    same([$seen->total, $seen->confirmed, $seen->txids], ['5000000', '4000000', ['s1', 's2']], 'solana tokens by reference or memo');
    same(array_values(array_map(fn ($c) => $c[1]['params'][0], array_filter($calls, fn ($c) => ($c[1]['method'] ?? '') === 'getSignaturesForAddress'))), [$ata], 'solana reads the associated token account');

    $signatures = [$merchant => [$sig('x', ['confirmationStatus' => 'confirmed'])]];
    $txs = ['x' => ['transaction' => ['message' => ['accountKeys' => array_map(fn ($k) => ['pubkey' => $k], ['Payer', $merchant, $reference]), 'instructions' => []]],
        'meta' => ['err' => null, 'preBalances' => [10000000, 5], 'postBalances' => [1000000, 8000005]]]];
    $seen = $readers()->read($chains['solana'], $coins['sol'], $merchant, '11111111', $now, $reference);
    same([$seen->total, $seen->confirmed], ['8000000', '0'], 'solana native balance change');

    $reader = new FakeReader();
    $gateway = gateway($reader, new Clock(), ['addresses' => ['solana' => $merchant], 'chains' => 'solana']);
    $order = $gateway->createOrder(5, 'usdcsol', 'r', '7');
    check((bool) preg_match('/^\d{8}$/', (string) $order['memo']), 'solana memo');
    same(strlen(Walletgate\Crypto::b58decode($order['reference'])), 32, 'solana reference');
    same($order['payment_uri'], "solana:$merchant?amount=5.00&spl-token=$usdc&reference={$order['reference']}&memo={$order['memo']}", 'solana pay link');
    $reader->seen = new Seen('5000000', '5000000');
    $checked = $gateway->checkOrder($order['id'], true);
    check(in_array($checked['status'], ['paid', 'done'], true), 'solana order paid');
    same(end($reader->references), $order['reference'], 'reader got the reference');

    $evm = gateway(new FakeReader(), new Clock(), ['chains' => 'hyperevm monad arc robinhood']);
    same(array_column($evm->listChains(), 'chain'), ['hyperevm', 'monad', 'arc', 'robinhood'], 'new evm chains');
});

run_test('rate limit retry', function () {
    $calls = 0;
    $pauses = [];
    $json = function () use (&$calls) {
        if (++$calls === 1) {
            throw new Walletgate\ChainError('HTTP 429 from base-rpc.publicnode.com');
        }
        return ['result' => '0x3'];
    };
    $r = new Readers([], $json, fn () => '', fn () => 0, fn ($m) => null, function ($s) use (&$pauses) {
        $pauses[] = $s;
    });
    $seen = $r->read(array_merge(Chains::chains()['base'], ['confirm_tag' => 'safe']), Chains::coins()['ethbase'], '0x9858EfFD232B4033E47d90003D41EC34EcaEda94');
    same([$seen->total, $pauses], ['3', [1.5]], 'retried after 429');
});

run_test('prices', function () {
    $calls = [];
    $now = 0;
    $fetch = function (string $url) use (&$calls) {
        $calls[] = $url;
        if (str_contains($url, 'coinbase')) {
            throw new RuntimeException('down');
        }
        if (str_contains($url, 'coingecko')) {
            return json_decode('{"the-open-network":{"usd":0.75}}', true);
        }
        throw new RuntimeException($url);
    };
    $rates = new Walletgate\Rates($fetch, function () use (&$now) {
        return $now;
    }, fn ($m) => null);
    same($rates->usd(Chains::coins()['ton']), '0.75', 'price from the second source');
    same($rates->usd(Chains::coins()['ton']), '0.75', 'cached price');
    same(count($calls), 2, 'cache hit');
    $now = 61;
    $rates->usd(Chains::coins()['ton']);
    same(count($calls), 4, 'cache expires');
    check(!array_filter($calls, fn ($u) => str_contains($u, 'binance')), 'binance not asked for TON');
    $zero = new Walletgate\Rates(fn ($u) => ['mantle' => ['usd' => 0]], fn () => 0, fn ($m) => null);
    throws(fn () => $zero->usd(Chains::coins()['mnt']), Walletgate\PriceError::class, 'zero price refused');
});

function store_contract(Store $store, string $name): void
{
    $order = fn (int $i, array $f = []) => array_merge([
        'id' => str_pad(dechex($i), 24, '0', STR_PAD_LEFT), 'customer_id' => 'c', 'ref' => 'r', 'usd' => '4', 'coin' => 'ton', 'network' => 'ton',
        'family' => 'ton', 'account' => 'acc', 'index' => 0, 'address' => 'UQ', 'memo' => (string) (10000000 + $i), 'reference' => null,
        'amount' => '4.00', 'units' => '4' . str_repeat('0', 30), 'rate' => null, 'status' => 'waiting', 'received' => '0', 'txids' => [],
        'late' => false, 'review_reason' => null, 'created_at' => 100 + $i, 'updated_at' => 100 + $i, 'expires_at' => 1000,
        'seen_at' => null, 'paid_at' => null, 'checked_at' => null,
    ], $f);
    $id = fn (int $i) => str_pad(dechex($i), 24, '0', STR_PAD_LEFT);
    $store->insert($order(1, ['txids' => ['a', 'b']]));
    $got = $store->get($id(1));
    same([$got['units'], $got['txids'], $got['late'], $got['index']], ['4' . str_repeat('0', 30), ['a', 'b'], false, 0], "$name round trip");
    same($store->get($id(99)), null, "$name missing");
    throws(fn () => $store->insert($order(2, ['memo' => '10000001'])), TagTaken::class, "$name unique memo");
    $store->insert($order(3, ['memo' => '10000001', 'network' => 'other']));
    $store->insert($order(4, ['memo' => null, 'network' => 'bsc']));
    $store->insert($order(5, ['memo' => null, 'network' => 'bsc']));
    same($store->move($id(1), ['confirming'], 'paid'), null, "$name move refused");
    $moved = $store->move($id(1), ['waiting', 'confirming'], 'paid', ['paid_at' => 5, 'late' => true]);
    same([$moved['status'], $moved['paid_at'], $moved['late']], ['paid', 5, true], "$name move");
    same($store->move($id(1), ['waiting', 'confirming'], 'paid'), null, "$name move once");
    $store->insert($order(6, ['status' => 'expired', 'expires_at' => 500]));
    $store->insert($order(7, ['status' => 'cancelled', 'expires_at' => 50]));
    $store->insert($order(8, ['status' => 'done', 'customer_id' => 'd']));
    $ids = fn (array $rows) => array_map(fn ($o) => $o['id'], $rows);
    $sorted = function (array $a) {
        sort($a);
        return $a;
    };
    same($sorted($ids($store->due())), [$id(3), $id(4), $id(5)], "$name due");
    same($sorted($ids($store->due(100))), [$id(3), $id(4), $id(5), $id(6)], "$name due late");
    same($store->openOrder('c')['id'], $id(5), "$name open order");
    same($store->openOrder('nobody'), null, "$name no open order");
    same($store->countSince('c', 104), 3, "$name count");
    same($ids($store->find(['done', 'expired'], null, 10)), [$id(8), $id(6)], "$name find");
    same($ids($store->find(null, 'bsc', 1)), [$id(5)], "$name find network");
    $store->update($id(3), ['received' => '7', 'txids' => ['x']]);
    same($store->get($id(3))['received'], '7', "$name update");
    $values = [];
    for ($i = 0; $i < 20; $i++) {
        $values[] = $store->nextIndex('evm', 'acc');
    }
    same($values, range(1, 20), "$name next index");
    same($store->nextIndex('evm', 'other'), 1, "$name separate counters");
}

run_test('stores', function () {
    store_contract(new MemoryStore(), 'memory');
    if (extension_loaded('pdo_sqlite')) {
        $file = tempnam(sys_get_temp_dir(), 'walletgate');
        store_contract(PdoStore::open('sqlite:' . $file), 'sqlite');
    }
    foreach (['WALLETGATE_TEST_MYSQL', 'WALLETGATE_TEST_POSTGRES'] as $var) {
        if ($url = getenv($var)) {
            store_contract(PdoStore::open($url, 't' . getmypid() . '_'), $var);
        }
    }
});

run_test('onPaid exactly once across processes', function () {
    if (!extension_loaded('pdo_sqlite') || !function_exists('proc_open')) {
        return;
    }
    $db = tempnam(sys_get_temp_dir(), 'walletgate');
    $log = tempnam(sys_get_temp_dir(), 'walletgate');
    $reader = new FakeReader();
    $gateway = new Gateway(['keys' => ['evm' => EVM_KEY], 'store' => 'sqlite:' . $db, 'readers' => $reader, 'rates' => new FixedRates(), 'logger' => fn ($m) => null]);
    $ids = [];
    for ($i = 0; $i < 5; $i++) {
        $ids[] = $gateway->createOrder(4, 'usdtbep')['id'];
    }
    $flags = array_values(array_filter($GLOBALS['argv'], fn ($a) => in_array($a, ['--gmp', '--bcmath'], true)));
    $procs = [];
    for ($i = 0; $i < 6; $i++) {
        $phpFlags = preg_split('/\s+/', trim((string) getenv('WALLETGATE_PHP_FLAGS')), -1, PREG_SPLIT_NO_EMPTY);
        $cmd = array_merge([PHP_BINARY], $phpFlags, [__FILE__, '--race-worker', $db, implode(',', $ids), $log], $flags);
        $procs[] = [proc_open($cmd, [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes), $pipes];
    }
    foreach ($procs as [$p, $pipes]) {
        $out = stream_get_contents($pipes[1]) . stream_get_contents($pipes[2]);
        if (proc_close($p) !== 0) {
            fwrite(STDERR, "race worker failed: $out\n");
        }
    }
    $lines = array_filter(explode("\n", (string) file_get_contents($log)));
    sort($lines);
    $want = $ids;
    sort($want);
    same($lines, $want, 'each order paid exactly once');
});

$total = $GLOBALS['passed'] + count($GLOBALS['failed']);
echo sprintf("PHP %s, %s: %d checks, %d failed\n", PHP_VERSION, BigMath::backend(), $total, count($GLOBALS['failed']));
exit($GLOBALS['failed'] ? 1 : 0);
