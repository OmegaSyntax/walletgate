<?php

declare(strict_types=1);

namespace Walletgate;

interface Store
{
    public const WAITING = 'waiting';
    public const CONFIRMING = 'confirming';
    public const PAID = 'paid';
    public const DONE = 'done';
    public const EXPIRED = 'expired';
    public const CANCELLED = 'cancelled';
    public const REVIEW = 'review';
    public const APPROVED = 'approved';
    public const REJECTED = 'rejected';
    public const ACTIVE = [self::WAITING, self::CONFIRMING];
    public const LAPSED = [self::EXPIRED, self::CANCELLED];

    public function nextIndex(string $family, string $accountId): int;

    public function insert(array $order): void;

    public function get(string $id): ?array;

    public function update(string $id, array $fields): void;

    public function move(string $id, array $from, string $to, array $fields = []): ?array;

    public function due(?int $lateSince = null): array;

    public function openOrder(string $customerId): ?array;

    public function countSince(string $customerId, int $since): int;

    public function find(?array $statuses, ?string $network, int $limit): array;
}

final class MemoryStore implements Store
{
    private array $orders = [];
    private array $counters = [];

    public function nextIndex(string $family, string $accountId): int
    {
        $key = "$family:$accountId";
        $this->counters[$key] = ($this->counters[$key] ?? 0) + 1;
        return $this->counters[$key];
    }

    public function insert(array $order): void
    {
        foreach (['memo', 'reference'] as $field) {
            if (!empty($order[$field])) {
                foreach ($this->orders as $o) {
                    if ($o['network'] === $order['network'] && $o[$field] === $order[$field]) {
                        throw new TagTaken($field);
                    }
                }
            }
        }
        $this->orders[$order['id']] = $order;
    }

    public function get(string $id): ?array
    {
        return $this->orders[$id] ?? null;
    }

    public function update(string $id, array $fields): void
    {
        if (isset($this->orders[$id])) {
            $this->orders[$id] = array_merge($this->orders[$id], $fields);
        }
    }

    public function move(string $id, array $from, string $to, array $fields = []): ?array
    {
        if (!isset($this->orders[$id]) || !in_array($this->orders[$id]['status'], $from, true)) {
            return null;
        }
        $this->orders[$id] = array_merge($this->orders[$id], $fields, ['status' => $to]);
        return $this->orders[$id];
    }

    public function due(?int $lateSince = null): array
    {
        return array_values(array_filter($this->orders, fn ($o) => in_array($o['status'], self::ACTIVE, true)
            || ($lateSince !== null && in_array($o['status'], self::LAPSED, true) && $o['expires_at'] > $lateSince)));
    }

    public function openOrder(string $customerId): ?array
    {
        $found = array_filter($this->orders, fn ($o) => $o['customer_id'] === $customerId && $o['status'] === self::WAITING);
        usort($found, fn ($a, $b) => $b['created_at'] <=> $a['created_at']);
        return $found[0] ?? null;
    }

    public function countSince(string $customerId, int $since): int
    {
        return count(array_filter($this->orders, fn ($o) => $o['customer_id'] === $customerId && $o['created_at'] > $since));
    }

    public function find(?array $statuses, ?string $network, int $limit): array
    {
        $found = array_filter($this->orders, fn ($o) => ($statuses === null || in_array($o['status'], $statuses, true)) && ($network === null || $o['network'] === $network));
        usort($found, fn ($a, $b) => $b['updated_at'] <=> $a['updated_at']);
        return array_slice($found, 0, $limit);
    }
}

final class PdoStore implements Store
{
    public const COLUMNS = ['id', 'customer_id', 'ref', 'usd', 'coin', 'network', 'family', 'account', 'idx', 'address', 'memo',
        'reference', 'amount', 'units', 'rate', 'status', 'received', 'txids', 'late', 'review_reason',
        'created_at', 'updated_at', 'expires_at', 'seen_at', 'paid_at', 'checked_at'];
    private const INTS = ['idx', 'late', 'created_at', 'updated_at', 'expires_at', 'seen_at', 'paid_at', 'checked_at'];

    private string $dialect;
    public string $orders;
    public string $counters;

    public function __construct(private \PDO $pdo, string $prefix = 'walletgate_')
    {
        $this->pdo->setAttribute(\PDO::ATTR_ERRMODE, \PDO::ERRMODE_EXCEPTION);
        $this->dialect = $pdo->getAttribute(\PDO::ATTR_DRIVER_NAME);
        if (!in_array($this->dialect, ['sqlite', 'mysql', 'pgsql'], true)) {
            throw new ConfigError("unsupported PDO driver {$this->dialect}");
        }
        $this->orders = $prefix . 'orders';
        $this->counters = $prefix . 'counters';
        if ($this->dialect === 'sqlite') {
            $this->pdo->setAttribute(\PDO::ATTR_TIMEOUT, 30);
            $this->pdo->exec('PRAGMA journal_mode=WAL');
        }
        $this->setup();
    }

    public static function open(string|\PDO $url, string $prefix = 'walletgate_'): Store
    {
        if ($url instanceof \PDO) {
            return new self($url, $prefix);
        }
        $url = trim($url);
        if ($url === 'memory' || $url === 'memory:') {
            return new MemoryStore();
        }
        if (str_starts_with($url, 'sqlite:')) {
            $path = substr($url, 7);
            $path = str_starts_with($path, '///') ? substr($path, 3) : (str_starts_with($path, '//') ? substr($path, 2) : $path);
            return new self(new \PDO('sqlite:' . (rawurldecode($path) ?: 'walletgate.db')), $prefix);
        }
        $parts = parse_url($url);
        $scheme = $parts['scheme'] ?? '';
        $user = isset($parts['user']) ? rawurldecode($parts['user']) : null;
        $pass = isset($parts['pass']) ? rawurldecode($parts['pass']) : null;
        $db = ltrim($parts['path'] ?? '', '/');
        $host = $parts['host'] ?? 'localhost';
        if ($scheme === 'mysql' || $scheme === 'mariadb') {
            return new self(new \PDO("mysql:host=$host;port=" . ($parts['port'] ?? 3306) . ";dbname=$db;charset=utf8mb4", $user, $pass), $prefix);
        }
        if ($scheme === 'postgres' || $scheme === 'postgresql' || $scheme === 'pgsql') {
            return new self(new \PDO("pgsql:host=$host;port=" . ($parts['port'] ?? 5432) . ";dbname=$db", $user, $pass), $prefix);
        }
        throw new ConfigError("unknown store URL, use sqlite:/path/walletgate.db, mysql://user:pass@host/db, postgresql://user:pass@host/db or memory:");
    }

    private function q(string $sql, array $params = []): \PDOStatement
    {
        $statement = $this->pdo->prepare($sql);
        $statement->execute(array_values($params));
        return $statement;
    }

    private function setup(): void
    {
        $text = $this->dialect === 'mysql' ? 'VARCHAR(191)' : 'TEXT';
        $big = $this->dialect === 'sqlite' ? 'INTEGER' : 'BIGINT';
        $cols = [];
        foreach (self::COLUMNS as $col) {
            $cols[] = match (true) {
                $col === 'id' => 'id ' . ($this->dialect === 'mysql' ? 'VARCHAR(32)' : 'TEXT') . ' PRIMARY KEY',
                in_array($col, self::INTS, true) => "$col $big",
                in_array($col, ['txids', 'review_reason', 'ref'], true) => "$col TEXT",
                default => "$col $text",
            };
        }
        $this->pdo->exec("CREATE TABLE IF NOT EXISTS {$this->orders} (" . implode(', ', $cols) . ')');
        $this->pdo->exec("CREATE TABLE IF NOT EXISTS {$this->counters} (id " . ($this->dialect === 'mysql' ? 'VARCHAR(191)' : 'TEXT') . " PRIMARY KEY, next $big NOT NULL)");
        foreach (['status' => 'status', 'customer' => 'customer_id, created_at', 'memo' => 'network, memo', 'reference' => 'network, reference'] as $name => $on) {
            $unique = in_array($name, ['memo', 'reference'], true) ? 'UNIQUE ' : '';
            $index = "{$this->orders}_$name";
            if ($this->dialect === 'mysql') {
                $exists = (int) $this->q('SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?', [$this->orders, $index])->fetchColumn();
                if (!$exists) {
                    $this->pdo->exec("CREATE {$unique}INDEX $index ON {$this->orders} ($on)");
                }
            } else {
                $this->pdo->exec("CREATE {$unique}INDEX IF NOT EXISTS $index ON {$this->orders} ($on)");
            }
        }
    }

    private function row(array|false $r): ?array
    {
        if ($r === false) {
            return null;
        }
        $o = [];
        foreach (self::COLUMNS as $col) {
            $o[$col] = $r[$col] ?? null;
        }
        foreach (self::INTS as $col) {
            if ($o[$col] !== null) {
                $o[$col] = (int) $o[$col];
            }
        }
        foreach (['id', 'customer_id', 'ref', 'usd', 'coin', 'network', 'family', 'account', 'address', 'amount', 'units', 'status', 'received'] as $col) {
            if ($o[$col] !== null) {
                $o[$col] = (string) $o[$col];
            }
        }
        $o['txids'] = json_decode($o['txids'] ?: '[]', true);
        $o['late'] = (bool) $o['late'];
        $o['index'] = $o['idx'];
        unset($o['idx']);
        return $o;
    }

    private function cols(array $fields): array
    {
        $out = [];
        foreach ($fields as $key => $value) {
            $col = $key === 'index' ? 'idx' : $key;
            if (!in_array($col, self::COLUMNS, true)) {
                throw new \InvalidArgumentException("unknown order field $key");
            }
            $out[$col] = match ($col) {
                'txids' => json_encode(array_values($value ?? [])),
                'late' => $value ? 1 : 0,
                default => $value,
            };
        }
        return $out;
    }

    public function nextIndex(string $family, string $accountId): int
    {
        $key = "$family:$accountId";
        if ($this->dialect === 'pgsql') {
            return (int) $this->q("INSERT INTO {$this->counters} (id, next) VALUES (?, 1) ON CONFLICT (id) DO UPDATE SET next = {$this->counters}.next + 1 RETURNING next", [$key])->fetchColumn();
        }
        if ($this->dialect === 'mysql') {
            $this->q("INSERT INTO {$this->counters} (id, next) VALUES (?, LAST_INSERT_ID(1)) ON DUPLICATE KEY UPDATE next = LAST_INSERT_ID(next + 1)", [$key]);
            return (int) $this->pdo->query('SELECT LAST_INSERT_ID()')->fetchColumn();
        }
        $this->pdo->exec('BEGIN IMMEDIATE');
        try {
            $this->q("INSERT OR IGNORE INTO {$this->counters} (id, next) VALUES (?, 0)", [$key]);
            $this->q("UPDATE {$this->counters} SET next = next + 1 WHERE id = ?", [$key]);
            $value = (int) $this->q("SELECT next FROM {$this->counters} WHERE id = ?", [$key])->fetchColumn();
            $this->pdo->exec('COMMIT');
            return $value;
        } catch (\Throwable $e) {
            $this->pdo->exec('ROLLBACK');
            throw $e;
        }
    }

    public function insert(array $order): void
    {
        $cols = $this->cols($order);
        try {
            $this->q("INSERT INTO {$this->orders} (" . implode(', ', array_keys($cols)) . ') VALUES (' . implode(', ', array_fill(0, count($cols), '?')) . ')', $cols);
        } catch (\PDOException $e) {
            if (in_array((string) $e->getCode(), ['23000', '23505'], true)) {
                throw new TagTaken($e->getMessage());
            }
            throw $e;
        }
    }

    public function get(string $id): ?array
    {
        return $this->row($this->q('SELECT ' . implode(', ', self::COLUMNS) . " FROM {$this->orders} WHERE id = ?", [$id])->fetch(\PDO::FETCH_ASSOC));
    }

    public function update(string $id, array $fields): void
    {
        $cols = $this->cols($fields);
        if ($cols) {
            $this->q("UPDATE {$this->orders} SET " . implode(', ', array_map(fn ($c) => "$c = ?", array_keys($cols))) . ' WHERE id = ?', [...array_values($cols), $id]);
        }
    }

    public function move(string $id, array $from, string $to, array $fields = []): ?array
    {
        $cols = $this->cols(array_merge($fields, ['status' => $to]));
        $statement = $this->q(
            "UPDATE {$this->orders} SET " . implode(', ', array_map(fn ($c) => "$c = ?", array_keys($cols)))
            . ' WHERE id = ? AND status IN (' . implode(', ', array_fill(0, count($from), '?')) . ')',
            [...array_values($cols), $id, ...$from]
        );
        return $statement->rowCount() === 1 ? $this->get($id) : null;
    }

    private function select(string $where, array $params, string $tail = ''): array
    {
        $rows = $this->q('SELECT ' . implode(', ', self::COLUMNS) . " FROM {$this->orders} WHERE $where $tail", $params)->fetchAll(\PDO::FETCH_ASSOC);
        return array_map(fn ($r) => $this->row($r), $rows);
    }

    public function due(?int $lateSince = null): array
    {
        $where = 'status IN (?, ?)';
        $params = self::ACTIVE;
        if ($lateSince !== null) {
            $where = "($where) OR (status IN (?, ?) AND expires_at > ?)";
            $params = [...$params, ...self::LAPSED, $lateSince];
        }
        return $this->select($where, $params);
    }

    public function openOrder(string $customerId): ?array
    {
        return $this->select('customer_id = ? AND status = ?', [$customerId, self::WAITING], 'ORDER BY created_at DESC LIMIT 1')[0] ?? null;
    }

    public function countSince(string $customerId, int $since): int
    {
        return (int) $this->q("SELECT COUNT(*) FROM {$this->orders} WHERE customer_id = ? AND created_at > ?", [$customerId, $since])->fetchColumn();
    }

    public function find(?array $statuses, ?string $network, int $limit): array
    {
        $where = ['1 = 1'];
        $params = [];
        if ($statuses !== null) {
            $where[] = 'status IN (' . implode(', ', array_fill(0, count($statuses), '?')) . ')';
            $params = [...$params, ...$statuses];
        }
        if ($network !== null) {
            $where[] = 'network = ?';
            $params[] = $network;
        }
        return $this->select(implode(' AND ', $where), $params, 'ORDER BY updated_at DESC LIMIT ' . max(1, $limit));
    }
}
