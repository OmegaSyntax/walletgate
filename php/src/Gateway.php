<?php

declare(strict_types=1);

namespace Walletgate;

final class Gateway
{
    public const VERSION = '0.3.2';
    public const LATE_EVERY = 10;
    public const LATE_WINDOW = 3 * 86400;
    public const CONFIRM_TIMEOUT = 2 * 86400;
    public const MAX_ORDERS_PER_DAY = 10;
    public const MANUAL_CHECK_GAP = 10;
    public const SCAN_LIMIT = 100;
    public const REUSE_MIN_LEFT = 600;
    public const EVENTS = ['detected', 'partial', 'paid', 'expired', 'review'];

    public array $accounts = [];
    public array $allChains = [];
    public array $chains = [];
    public array $coins = [];
    public Store $store;
    public ChainReader $readers;
    public PriceSource $rates;
    public int $orderMinutes;
    public int $toleranceBp;
    private $clock;
    private $log;
    private array $handlers = ['detected' => [], 'partial' => [], 'paid' => [], 'expired' => [], 'review' => []];

    public function __construct(array $config = [])
    {
        try {
            BigMath::useGmp();
            Keys::ensureSelftest();
        } catch (ConfigError $e) {
            throw $e;
        } catch (\Throwable $e) {
            throw new ConfigError('address self-test failed, refusing to run: ' . $e->getMessage());
        }
        $errors = [];
        $this->clock = $config['clock'] ?? 'time';
        $this->log = $config['logger'] ?? static function (string $message): void {
            error_log($message);
        };
        $families = Chains::families();
        foreach ($config['keys'] ?? [] as $family => $text) {
            if (!$text) {
                continue;
            }
            if (!isset($families[$family])) {
                $errors[] = 'keys: unknown family ' . json_encode($family);
            } elseif ($families[$family]['model'] !== 'A') {
                $errors[] = "keys: $family takes an address, put it in addresses";
            } else {
                try {
                    $this->accounts[$family] = new AccountKey((string) $text, $family);
                } catch (\InvalidArgumentException $e) {
                    $errors[] = "{$families[$family]['env']}: {$e->getMessage()}";
                }
            }
        }
        foreach ($config['addresses'] ?? [] as $family => $text) {
            if (!$text) {
                continue;
            }
            if (!isset($families[$family]) || $families[$family]['model'] !== 'B') {
                $errors[] = 'addresses: unknown tag chain ' . json_encode($family);
                continue;
            }
            try {
                $this->accounts[$family] = $families[$family]['kind'] === 'solana' ? new SolanaAddress((string) $text) : new TonAddress((string) $text);
            } catch (\InvalidArgumentException $e) {
                $errors[] = "{$families[$family]['env']}: {$e->getMessage()}";
            }
        }
        $apiKeys = array_filter($config['api_keys'] ?? []);
        $endpoints = [];
        foreach (array_filter($config['endpoints'] ?? []) as $id => $value) {
            $endpoints[$id] = is_array($value) ? array_values($value) : preg_split('/[\s,]+/', trim((string) $value));
        }
        $confirmations = $config['confirmations'] ?? [];
        foreach (Chains::chains() as $id => $chain) {
            if (isset($endpoints[$id])) {
                $chain['endpoints'] = $endpoints[$id];
            } elseif ($chain['keyed_endpoint'] !== '' && !empty($apiKeys[$chain['api_key']])) {
                $chain['endpoints'] = array_values(array_unique([$chain['keyed_endpoint'], ...$chain['endpoints']]));
            }
            if (array_key_exists($id, $confirmations)) {
                if (!is_numeric($confirmations[$id]) || (string) (int) $confirmations[$id] !== trim((string) $confirmations[$id])) {
                    $errors[] = "confirmations for $id must be a whole number";
                } else {
                    $chain['confirmations'] = max(0, (int) $confirmations[$id]);
                }
            }
            $this->allChains[$id] = $chain;
        }
        foreach (array_merge(array_keys($endpoints), array_keys($confirmations)) as $name) {
            if (!isset(Chains::chains()[$name])) {
                $errors[] = 'unknown chain ' . json_encode($name) . ' in endpoints/confirmations';
            }
        }
        $order = self::split($config['chains'] ?? null) ?? Chains::defaultOrder();
        foreach ($order as $id) {
            if (!isset(Chains::chains()[$id])) {
                $errors[] = 'chains: unknown chain ' . json_encode($id) . ', use some of: ' . implode(' ', Chains::defaultOrder());
            }
        }
        $wanted = self::split($config['coins'] ?? null);
        foreach ($wanted ?? [] as $id) {
            if (!isset(Chains::coins()[$id])) {
                $errors[] = 'coins: unknown coin ' . json_encode($id) . ', use some of: ' . implode(' ', array_keys(Chains::coins()));
            }
        }
        $minutes = $config['order_minutes'] ?? 120;
        if (!is_numeric($minutes) || (int) $minutes != $minutes || $minutes < 5 || $minutes > 10080) {
            $errors[] = 'order_minutes must be a whole number from 5 to 10080';
        }
        $this->orderMinutes = (int) $minutes;
        try {
            $this->toleranceBp = Amounts::toleranceBp($config['tolerance_percent'] ?? '1');
        } catch (\InvalidArgumentException) {
            $this->toleranceBp = 0;
            $errors[] = 'tolerance_percent must be a number such as 1 or 0.5';
        }
        if ($errors) {
            throw new ConfigError("walletgate setup problem:\n- " . implode("\n- ", $errors));
        }
        foreach (array_unique($order) as $id) {
            $chain = Chains::chains()[$id] ?? null;
            if (!$chain || !isset($this->accounts[$chain['family']])) {
                continue;
            }
            $coins = array_filter(Chains::coins(), fn ($c) => $c['chain'] === $id && ($wanted === null || in_array($c['id'], $wanted, true)));
            if (!$coins) {
                continue;
            }
            $this->chains[$id] = $this->allChains[$id];
            $this->coins += $coins;
        }
        $store = $config['store'] ?? null;
        $this->store = $store instanceof Store ? $store : PdoStore::open($store ?: (getenv('WALLETGATE_STORE') ?: 'sqlite:walletgate.db'));
        $this->readers = $config['readers'] ?? new Readers($apiKeys, null, null, $this->clock, $this->log);
        $this->rates = $config['rates'] ?? new Rates(null, $this->clock, $this->log);
        foreach (['detected' => 'on_detected', 'partial' => 'on_partial', 'paid' => 'on_paid', 'expired' => 'on_expired', 'review' => 'on_review'] as $event => $key) {
            if (!empty($config[$key])) {
                $this->handlers[$event][] = $config[$key];
            }
        }
    }

    private static function split(mixed $value): ?array
    {
        if ($value === null || $value === '' || $value === []) {
            return null;
        }
        return is_array($value) ? array_map('strval', array_values($value)) : preg_split('/[\s,]+/', trim((string) $value), -1, PREG_SPLIT_NO_EMPTY);
    }

    public static function fromEnv(?array $env = null, array $overrides = []): self
    {
        $get = fn (string $name) => $env === null ? (getenv($name) ?: ($_ENV[$name] ?? $_SERVER[$name] ?? null)) : ($env[$name] ?? null);
        $config = ['keys' => [], 'addresses' => [], 'endpoints' => [], 'confirmations' => []];
        foreach (Chains::families() as $family => $spec) {
            if ($value = $get($spec['env'])) {
                $config[$spec['model'] === 'A' ? 'keys' : 'addresses'][$family] = $value;
            }
        }
        foreach (array_keys(Chains::chains()) as $id) {
            if ($value = $get('WALLETGATE_' . strtoupper($id) . '_API')) {
                $config['endpoints'][$id] = $value;
            }
            if (($value = $get('WALLETGATE_' . strtoupper($id) . '_CONFIRMATIONS')) !== null && $value !== false && $value !== '') {
                $config['confirmations'][$id] = $value;
            }
        }
        $config['api_keys'] = ['trongrid' => $get('WALLETGATE_TRONGRID_API_KEY'), 'toncenter' => $get('WALLETGATE_TONCENTER_API_KEY')];
        $config['chains'] = $get('WALLETGATE_CHAINS') ?: null;
        $config['coins'] = $get('WALLETGATE_COINS') ?: null;
        $config['order_minutes'] = $get('WALLETGATE_ORDER_MINUTES') ?: 120;
        $config['tolerance_percent'] = $get('WALLETGATE_TOLERANCE_PERCENT') ?: '1';
        $config['store'] = $get('WALLETGATE_STORE') ?: null;
        return new self(array_merge($config, $overrides));
    }

    public function on(string $event, callable $handler): self
    {
        if (!in_array($event, self::EVENTS, true)) {
            throw new \InvalidArgumentException("unknown event $event, use one of: " . implode(', ', self::EVENTS));
        }
        $this->handlers[$event][] = $handler;
        return $this;
    }

    public function onDetected(callable $h): self
    {
        return $this->on('detected', $h);
    }

    public function onPartial(callable $h): self
    {
        return $this->on('partial', $h);
    }

    public function onPaid(callable $h): self
    {
        return $this->on('paid', $h);
    }

    public function onExpired(callable $h): self
    {
        return $this->on('expired', $h);
    }

    public function onReview(callable $h): self
    {
        return $this->on('review', $h);
    }

    public function enabled(): bool
    {
        return (bool) $this->coins;
    }

    private function now(): int
    {
        return (int) ($this->clock)();
    }

    public function listChains(): array
    {
        $out = [];
        foreach ($this->chains as $chain) {
            $coins = [];
            foreach ($this->coins as $coin) {
                if ($coin['chain'] === $chain['id']) {
                    $coins[] = ['id' => $coin['id'], 'symbol' => $coin['symbol'], 'name' => $coin['name'] ?: $coin['symbol'], 'stable' => (bool) $coin['stable']];
                }
            }
            $out[] = ['chain' => $chain['id'], 'name' => $chain['name'], 'short' => $chain['short'], 'model' => Chains::model($chain),
                'memo_kind' => Chains::memoKind($chain), 'eta' => $chain['eta'], 'coins' => $coins];
        }
        return $out;
    }

    public function createOrder(mixed $usd, mixed $coin, mixed $ref = '', mixed $customerId = null): array
    {
        if (!is_string($coin) || !isset($this->coins[$coin])) {
            throw new OrderError('coin ' . json_encode(is_scalar($coin) ? substr((string) $coin, 0, 40) : gettype($coin)) . ' is not offered');
        }
        $coin = $this->coins[$coin];
        try {
            $usdText = Amounts::normalize($usd);
            [$value, $scale] = Amounts::parse($usdText);
        } catch (\InvalidArgumentException) {
            throw new OrderError('usd must be a positive number');
        }
        if (BigMath::isZero($value) || BigMath::cmp($value, BigMath::mul(BigMath::of(1000000), BigMath::pow10($scale))) > 0) {
            throw new OrderError('usd must be more than 0 and at most 1000000');
        }
        $ref = $ref === null ? '' : (string) $ref;
        if (strlen($ref) > 256) {
            throw new OrderError('ref is longer than 256 characters');
        }
        $customerId = $customerId === null ? null : (string) $customerId;
        if ($customerId !== null && strlen($customerId) > 128) {
            throw new OrderError('customer_id is longer than 128 characters');
        }
        $now = $this->now();

        if ($customerId !== null) {
            $current = $this->store->openOrder($customerId);
            if ($current && Amounts::cmp($current['received'] ?: '0', '0') === 0) {
                if ($current['coin'] === $coin['id'] && $current['ref'] === $ref && $current['usd'] === $usdText && $current['expires_at'] > $now + self::REUSE_MIN_LEFT) {
                    return $this->view($current);
                }
                $this->store->move($current['id'], [Store::WAITING], Store::CANCELLED, ['updated_at' => $now]);
            }
            if ($this->store->countSince($customerId, $now - 86400) >= self::MAX_ORDERS_PER_DAY) {
                throw new LimitError('too many orders today for this customer');
            }
        }

        $chain = $this->allChains[$coin['chain']];
        $rate = null;
        if (!$coin['stable']) {
            try {
                $rate = $this->rates->usd($coin);
            } catch (\Throwable $e) {
                throw new PriceError("couldn't get the {$coin['symbol']} price right now, try again in a minute");
            }
        }
        [$amount, $units] = Amounts::orderAmount($usdText, $rate, (int) $coin['places'], (int) $coin['decimals']);
        $account = $this->accounts[$chain['family']];
        [$index, $address] = Chains::model($chain) === 'A' ? $this->freshAddress($chain, $coin, $account) : [0, $account->address()];
        $order = [
            'id' => '', 'customer_id' => $customerId, 'ref' => $ref, 'usd' => $usdText, 'coin' => $coin['id'], 'network' => $chain['id'],
            'family' => $chain['family'], 'account' => $account->id, 'index' => $index, 'address' => $address, 'memo' => null,
            'reference' => null, 'amount' => $amount, 'units' => $units, 'rate' => $rate, 'status' => Store::WAITING, 'received' => '0',
            'txids' => [], 'late' => false, 'review_reason' => null, 'created_at' => $now, 'updated_at' => $now,
            'expires_at' => $now + $this->orderMinutes * 60, 'seen_at' => null, 'paid_at' => null, 'checked_at' => null,
        ];
        for ($attempt = 0; $attempt < 20; $attempt++) {
            $order['id'] = bin2hex(random_bytes(12));
            if (Chains::model($chain) === 'B') {
                $order['memo'] = (string) random_int(10000000, 99999999);
            }
            if ($chain['family'] === 'solana') {
                $order['reference'] = Crypto::b58encode(random_bytes(32));
            }
            try {
                $this->store->insert($order);
                return $this->view($order);
            } catch (TagTaken) {
                continue;
            }
        }
        throw new WalletgateError("couldn't pick a unique order tag, try again");
    }

    private function freshAddress(array $chain, array $coin, Account $account): array
    {
        for ($i = 0; $i < self::SCAN_LIMIT; $i++) {
            $index = $this->store->nextIndex($chain['family'], $account->id);
            try {
                $candidate = $account->address($index);
            } catch (\InvalidArgumentException) {
                continue;
            }
            try {
                $used = Amounts::cmp($this->readers->read($chain, $coin, $candidate)->total, '0') > 0;
            } catch (\Throwable $e) {
                throw new ChainError("can't check {$chain['name']} right now, so no address was handed out: {$e->getMessage()}");
            }
            if (!$used) {
                return [$index, $candidate];
            }
        }
        throw new ChainError("no unused {$chain['name']} address found in " . self::SCAN_LIMIT . ' tries');
    }

    private function load(mixed $id): ?array
    {
        if (!is_string($id) || !preg_match('/^[0-9a-f]{24}$/D', $id)) {
            return null;
        }
        return $this->store->get($id);
    }

    public function getOrder(mixed $id): ?array
    {
        $order = $this->load($id);
        return $order ? $this->view($order) : null;
    }

    public function checkOrder(mixed $id, bool $force = false): ?array
    {
        $order = $this->load($id);
        if (!$order) {
            return null;
        }
        $error = null;
        if (in_array($order['status'], Store::ACTIVE, true)) {
            $now = $this->now();
            if ($force || $now - (int) ($order['checked_at'] ?? 0) >= self::MANUAL_CHECK_GAP) {
                $this->store->update($order['id'], ['checked_at' => $now]);
                try {
                    $this->process($order['id']);
                } catch (\Throwable $e) {
                    $error = $e->getMessage();
                    ($this->log)("walletgate: checking order {$order['id']} failed: $error");
                }
                $order = $this->store->get($order['id']);
            }
        }
        $view = $this->view($order);
        if ($error !== null) {
            $view['check_error'] = $error;
        }
        return $view;
    }

    public function cancelOrder(mixed $id, mixed $customerId = null): bool
    {
        $order = $this->load($id);
        if (!$order || ($customerId !== null && $order['customer_id'] !== (string) $customerId)) {
            return false;
        }
        if (Amounts::cmp($order['received'] ?: '0', '0') > 0) {
            return false;
        }
        return $this->store->move($order['id'], [Store::WAITING], Store::CANCELLED, ['updated_at' => $this->now()]) !== null;
    }

    public function checkDue(): int
    {
        $passes = $this->store->nextIndex('watch', 'passes');
        $lateSince = $passes % self::LATE_EVERY === 1 ? $this->now() - self::LATE_WINDOW : null;
        $checked = 0;
        foreach ($this->store->due($lateSince) as $order) {
            try {
                $this->process($order['id']);
                $checked++;
            } catch (\Throwable $e) {
                ($this->log)("walletgate: checking order {$order['id']} failed, will retry: {$e->getMessage()}");
            }
        }
        return $checked;
    }

    public function approve(mixed $id): ?array
    {
        $order = $this->load($id);
        if (!$order) {
            return null;
        }
        $order = $this->store->move($order['id'], [Store::REVIEW], Store::APPROVED, ['updated_at' => $this->now()]);
        if (!$order) {
            return null;
        }
        try {
            $this->emit('paid', $order, true);
        } catch (\Throwable $e) {
            $this->store->update($order['id'], ['review_reason' => 'approved, but the onPaid handler failed: ' . $e->getMessage()]);
            throw $e;
        }
        return $this->view($order);
    }

    public function reject(mixed $id): ?array
    {
        $order = $this->load($id);
        if (!$order) {
            return null;
        }
        $moved = $this->store->move($order['id'], [Store::REVIEW], Store::REJECTED, ['updated_at' => $this->now()]);
        return $moved ? $this->view($moved) : null;
    }

    public function selfCheck(): array
    {
        $out = [];
        foreach ($this->accounts as $family => $account) {
            $out[] = ['family' => $family, 'label' => $account->label, 'index' => 0, 'address' => $account->address(0),
                'chains' => array_keys(array_filter(Chains::chains(), fn ($c) => $c['family'] === $family))];
        }
        return $out;
    }

    public function exportPaid(string $chain): array
    {
        $out = [];
        foreach ($this->store->find(null, $chain, 1000000) as $o) {
            if (!in_array($o['status'], Store::ACTIVE, true) && Amounts::cmp($o['received'] ?: '0', '0') > 0 && (Chains::families()[$o['family']]['model'] ?? '') === 'A') {
                $out[] = ['order_id' => $o['id'], 'index' => $o['index'], 'address' => $o['address'], 'coin' => $o['coin'],
                    'status' => $o['status'], 'received' => $o['received'], 'account' => $o['account']];
            }
        }
        return $out;
    }

    public function findOrders(?array $statuses = null, ?string $chain = null, int $limit = 50): array
    {
        return array_map(fn ($o) => $this->view($o), $this->store->find($statuses, $chain, $limit));
    }

    public function reviews(int $limit = 50): array
    {
        return $this->findOrders([Store::REVIEW], null, $limit);
    }

    public function process(string $id): void
    {
        $order = $this->store->get($id);
        if (!$order || !in_array($order['status'], [...Store::ACTIVE, ...Store::LAPSED], true)) {
            return;
        }
        $now = $this->now();
        if (in_array($order['status'], Store::LAPSED, true) && $order['expires_at'] <= $now - self::LATE_WINDOW) {
            return;
        }
        $coin = Chains::coins()[$order['coin']];
        $chain = $this->allChains[$coin['chain']];
        $seen = $order['reference']
            ? $this->readers->read($chain, $coin, $order['address'], $order['memo'], (int) $order['created_at'], $order['reference'])
            : $this->readers->read($chain, $coin, $order['address'], $order['memo'], (int) $order['created_at']);
        $this->apply($order, $coin, $seen, $now);
    }

    private function apply(array $order, array $coin, Seen $seen, int $now): void
    {
        $status = $order['status'];
        $enough = Amounts::enough($order['units'], $this->toleranceBp);
        $before = $order['received'] ?: '0';
        $changed = Amounts::cmp($seen->total, $before) !== 0;
        $hasTotal = Amounts::cmp($seen->total, '0') > 0;

        if ($changed) {
            $fields = ['received' => $seen->total, 'txids' => $seen->txids, 'updated_at' => $now];
            if ($hasTotal && !$order['seen_at']) {
                $fields['seen_at'] = $now;
            }
            $this->store->update($order['id'], $fields);
            $order = array_merge($order, $fields);
        }

        if (in_array($status, Store::LAPSED, true)) {
            if (!$hasTotal) {
                return;
            }
            if (Amounts::cmp($seen->total, $enough) < 0) {
                $this->toReview($order, 'paid after the order had expired, and less than the price', $now);
                return;
            }
            if (!$coin['stable']) {
                $this->toReview($order, "paid after the order had expired, the {$coin['symbol']} rate may have changed", $now);
                return;
            }
            $moved = $this->store->move($order['id'], [$status], Store::CONFIRMING, ['late' => true, 'updated_at' => $now]);
            if (!$moved) {
                return;
            }
            $order = $moved;
            $status = Store::CONFIRMING;
            if (Amounts::cmp($seen->confirmed, $enough) < 0) {
                $this->emit('detected', $order);
            }
        }

        if (Amounts::cmp($seen->confirmed, $enough) >= 0) {
            $this->complete($order, $now);
            return;
        }

        if (Amounts::cmp($seen->total, $enough) >= 0 && $status === Store::WAITING) {
            $moved = $this->store->move($order['id'], [Store::WAITING], Store::CONFIRMING, ['updated_at' => $now]);
            if ($moved) {
                $this->emit('detected', $moved);
            }
            return;
        }

        if ($status === Store::CONFIRMING) {
            if ($now - (int) ($order['seen_at'] ?? $now) > self::CONFIRM_TIMEOUT) {
                $this->toReview($order, 'the payment was seen but did not confirm within 2 days', $now);
            }
            return;
        }

        if ($now < $order['expires_at']) {
            if ($changed && $hasTotal) {
                $this->emit('partial', $order);
            }
            return;
        }
        if ($hasTotal) {
            $got = Amounts::display($seen->total, (int) $coin['decimals']);
            $this->toReview($order, "paid $got of {$order['amount']} {$coin['symbol']} before the order expired", $now);
        } else {
            $moved = $this->store->move($order['id'], [Store::WAITING], Store::EXPIRED, ['updated_at' => $now]);
            if ($moved) {
                $this->emit('expired', $moved);
            }
        }
    }

    private function complete(array $order, int $now): void
    {
        $paid = $this->store->move($order['id'], Store::ACTIVE, Store::PAID, ['paid_at' => $now, 'updated_at' => $now]);
        if (!$paid) {
            return;
        }
        try {
            $this->emit('paid', $paid, true);
        } catch (\Throwable $e) {
            ($this->log)("walletgate: onPaid handler failed for order {$paid['id']}: {$e->getMessage()}");
            $moved = $this->store->move($paid['id'], [Store::PAID], Store::REVIEW, ['review_reason' => 'paid, but the onPaid handler failed: ' . $e->getMessage(), 'updated_at' => $now]);
            if ($moved) {
                $this->emit('review', $moved);
            }
            return;
        }
        $this->store->move($paid['id'], [Store::PAID], Store::DONE, ['updated_at' => $now]);
    }

    private function toReview(array $order, string $reason, int $now): void
    {
        $moved = $this->store->move($order['id'], [$order['status']], Store::REVIEW, ['review_reason' => $reason, 'updated_at' => $now]);
        if ($moved) {
            $this->emit('review', $moved);
        }
    }

    private function emit(string $event, array $order, bool $strict = false): void
    {
        $view = $this->view($order);
        foreach ($this->handlers[$event] as $handler) {
            try {
                $handler($view);
            } catch (\Throwable $e) {
                if ($strict) {
                    throw $e;
                }
                ($this->log)("walletgate: $event handler failed for order {$order['id']}: {$e->getMessage()}");
            }
        }
    }

    public function view(array $order): array
    {
        $coin = Chains::coins()[$order['coin']];
        $chain = $this->allChains[$coin['chain']];
        $received = $order['received'] ?: '0';
        $values = ['{address}' => $order['address'], '{amount}' => $order['amount'], '{units}' => $order['units'],
            '{memo}' => rawurlencode((string) ($order['memo'] ?? '')), '{contract}' => $coin['contract'],
            '{reference}' => (string) ($order['reference'] ?? ''), '{chain_id}' => (string) ($chain['chain_id'] ?? '')];
        $link = $coin['link'] ?: $chain['link'];
        return array_merge($order, [
            'symbol' => $coin['symbol'],
            'chain_name' => $chain['name'],
            'decimals' => (int) $coin['decimals'],
            'stable' => (bool) $coin['stable'],
            'memo_kind' => $order['memo'] ? Chains::memoKind($chain) : '',
            'payment_uri' => strtr($coin['uri'] ?: $chain['uri'], $values),
            'wallet_url' => $link ? strtr($link, $values) : '',
            'explorer_url' => str_replace('{address}', $order['address'], $chain['explorer']),
            'received_amount' => Amounts::display($received, (int) $coin['decimals']),
            'remaining' => $order['status'] === Store::WAITING && Amounts::cmp($received, '0') > 0
                ? Amounts::remaining($order['units'], $received, (int) $coin['decimals'], (int) $coin['places']) : '',
            'eta' => $chain['eta'],
        ]);
    }
}
