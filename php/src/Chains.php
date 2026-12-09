<?php

declare(strict_types=1);

namespace Walletgate;

final class Chains
{
    private static ?array $data = null;

    public static function dataDir(): string
    {
        return dirname(__DIR__) . '/data';
    }

    public static function data(): array
    {
        if (self::$data === null) {
            $data = json_decode((string) file_get_contents(self::dataDir() . '/chains.json'), true);
            $data['chains_by_id'] = [];
            foreach ($data['chains'] as $chain) {
                $data['chains_by_id'][$chain['id']] = $chain + ['uri' => '{address}', 'link' => '', 'confirm_tag' => '', 'api_key' => '', 'keyed_endpoint' => ''];
            }
            $data['coins_by_id'] = [];
            foreach ($data['coins'] as $coin) {
                $data['coins_by_id'][$coin['id']] = $coin + ['contract' => '', 'stable' => false, 'price' => [], 'name' => '', 'uri' => '', 'link' => ''];
            }
            self::$data = $data;
        }
        return self::$data;
    }

    public static function families(): array
    {
        return self::data()['families'];
    }

    public static function keyVersions(): array
    {
        return self::data()['key_versions'];
    }

    public static function defaultOrder(): array
    {
        return self::data()['default_order'];
    }

    public static function chains(): array
    {
        return self::data()['chains_by_id'];
    }

    public static function coins(): array
    {
        return self::data()['coins_by_id'];
    }

    public static function model(array $chain): string
    {
        return self::families()[$chain['family']]['model'];
    }

    public static function memoKind(array $chain): string
    {
        return self::families()[$chain['family']]['memo_kind'] ?? '';
    }
}
