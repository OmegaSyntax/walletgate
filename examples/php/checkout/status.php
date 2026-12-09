<?php

declare(strict_types=1);

$gateway = require __DIR__ . '/walletgate.php';
$order = $gateway->checkOrder((string) ($_GET['id'] ?? ''));
header('Content-Type: application/json');
header('Cache-Control: no-store');
if (!$order) {
    http_response_code(404);
    exit('{"error":"not found"}');
}
echo json_encode($order);
