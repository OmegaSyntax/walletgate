<?php

declare(strict_types=1);

namespace Walletgate;

final class Http
{
    public static int $timeout = 20;

    public static function json(string $url, mixed $body = null, array $headers = []): mixed
    {
        $headers = array_merge(['User-Agent' => 'walletgate/0.1', 'Accept' => 'application/json'], $headers);
        if ($body !== null) {
            $headers['Content-Type'] = 'application/json';
        }
        $text = self::request($url, $body === null ? null : json_encode($body), $headers);
        return trim($text) === '' ? null : json_decode($text, true, 512, JSON_BIGINT_AS_STRING | JSON_THROW_ON_ERROR);
    }

    public static function text(string $url, array $headers = []): string
    {
        return self::request($url, null, array_merge(['User-Agent' => 'walletgate/0.1'], $headers));
    }

    private static function request(string $url, ?string $payload, array $headers): string
    {
        $lines = [];
        foreach ($headers as $name => $value) {
            $lines[] = "$name: $value";
        }
        if (function_exists('curl_init')) {
            $ch = curl_init($url);
            curl_setopt_array($ch, [
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_TIMEOUT => self::$timeout,
                CURLOPT_CONNECTTIMEOUT => 10,
                CURLOPT_HTTPHEADER => $lines,
                CURLOPT_FOLLOWLOCATION => true,
                CURLOPT_MAXREDIRS => 3,
            ]);
            if ($payload !== null) {
                curl_setopt($ch, CURLOPT_POST, true);
                curl_setopt($ch, CURLOPT_POSTFIELDS, $payload);
            }
            $text = curl_exec($ch);
            $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
            $error = curl_error($ch);
            curl_close($ch);
            if ($text === false) {
                throw new ChainError("request to " . parse_url($url, PHP_URL_HOST) . " failed: $error");
            }
        } else {
            $context = stream_context_create(['http' => [
                'method' => $payload === null ? 'GET' : 'POST',
                'header' => implode("\r\n", $lines),
                'content' => $payload ?? '',
                'timeout' => self::$timeout,
                'ignore_errors' => true,
            ]]);
            $text = @file_get_contents($url, false, $context);
            if ($text === false) {
                throw new ChainError('request to ' . parse_url($url, PHP_URL_HOST) . ' failed' . (str_starts_with($url, 'https') && !extension_loaded('openssl') ? ' (PHP needs the curl or openssl extension for https)' : ''));
            }
            $status = 0;
            foreach ($http_response_header ?? [] as $line) {
                if (preg_match('#^HTTP/\S+\s+(\d{3})#', $line, $m)) {
                    $status = (int) $m[1];
                }
            }
        }
        if ($status >= 400) {
            throw new ChainError("HTTP $status from " . parse_url($url, PHP_URL_HOST));
        }
        return $text;
    }
}
