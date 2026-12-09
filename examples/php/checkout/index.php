<?php

declare(strict_types=1);

$gateway = require __DIR__ . '/walletgate.php';

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    try {
        $order = $gateway->createOrder(usd: 4, coin: (string) ($_POST['coin'] ?? ''), ref: 'ebook-42');
        header('Location: pay.php?id=' . urlencode($order['id']), true, 303);
        exit;
    } catch (Walletgate\WalletgateError $e) {
        $error = $e->getMessage();
    }
}
?>
<!doctype html>
<meta name="viewport" content="width=device-width">
<title>Checkout</title>
<h1>E-book, $4</h1>
<?php if (!empty($error)): ?><p style="color:#b00"><?= htmlspecialchars($error) ?></p><?php endif ?>
<form method="post">
  <select name="coin">
    <?php foreach ($gateway->listChains() as $chain): ?>
      <?php foreach ($chain['coins'] as $coin): ?>
        <option value="<?= htmlspecialchars($coin['id']) ?>"><?= htmlspecialchars("{$coin['symbol']} on {$chain['name']}") ?></option>
      <?php endforeach ?>
    <?php endforeach ?>
  </select>
  <button>Pay with crypto</button>
</form>
