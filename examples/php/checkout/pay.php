<?php

declare(strict_types=1);

$gateway = require __DIR__ . '/walletgate.php';
$order = $gateway->getOrder((string) ($_GET['id'] ?? ''));
if (!$order) {
    http_response_code(404);
    exit('Order not found');
}
?>
<!doctype html>
<meta name="viewport" content="width=device-width">
<title>Pay</title>
<div id="pay"></div>
<script src="walletgate-widget.js"></script>
<script>
  WalletgateWidget.mount("#pay", {
    order: <?= json_encode($order, JSON_HEX_TAG | JSON_HEX_AMP) ?>,
    statusUrl: "status.php?id=<?= urlencode($order['id']) ?>",
  });
</script>
