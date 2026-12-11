<?php
/**
 * Plugin Name: walletgate for WooCommerce
 * Description: Crypto payments straight to your own wallet: USDT, USDC, BTC, LTC, ETH, TON and more. No payment provider, no custody.
 * Version: 0.3.2
 * Requires PHP: 8.1
 * Requires Plugins: woocommerce
 * License: MIT
 */

if (!defined('ABSPATH')) {
    exit;
}

require_once __DIR__ . '/lib/autoload.php';

function walletgate_wc_settings(): array
{
    return get_option('woocommerce_walletgate_settings', []) ?: [];
}

function walletgate_wc_pdo(): PDO
{
    $host = DB_HOST;
    $dsn = 'mysql:dbname=' . DB_NAME . ';charset=utf8mb4';
    if (preg_match('/^(.*):(\/.+)$/', $host, $m)) {
        $dsn .= ';host=' . ($m[1] ?: 'localhost') . ';unix_socket=' . $m[2];
    } elseif (preg_match('/^(.*):(\d+)$/', $host, $m)) {
        $dsn .= ';host=' . $m[1] . ';port=' . $m[2];
    } else {
        $dsn .= ';host=' . $host;
    }
    return new PDO($dsn, DB_USER, DB_PASSWORD);
}

function walletgate_wc_gateway(): ?Walletgate\Gateway
{
    static $gateway = false;
    if ($gateway !== false) {
        return $gateway;
    }
    global $wpdb;
    $s = walletgate_wc_settings();
    try {
        $gateway = new Walletgate\Gateway([
            'keys' => ['btc' => $s['btc_key'] ?? '', 'ltc' => $s['ltc_key'] ?? '', 'evm' => $s['evm_key'] ?? '', 'tron' => $s['tron_key'] ?? ''],
            'addresses' => ['ton' => $s['ton_address'] ?? ''],
            'chains' => ($s['chains'] ?? '') ?: null,
            'coins' => ($s['coins'] ?? '') ?: null,
            'order_minutes' => ($s['order_minutes'] ?? '') ?: 120,
            'tolerance_percent' => ($s['tolerance_percent'] ?? '') ?: '1',
            'api_keys' => ['trongrid' => $s['trongrid_key'] ?? '', 'toncenter' => $s['toncenter_key'] ?? ''],
            'store' => new Walletgate\PdoStore(walletgate_wc_pdo(), $wpdb->prefix . 'walletgate_'),
        ]);
    } catch (Throwable $e) {
        error_log('walletgate: ' . $e->getMessage());
        update_option('walletgate_setup_error', $e->getMessage(), false);
        return $gateway = null;
    }
    delete_option('walletgate_setup_error');
    $find = function (array $order): ?WC_Order {
        $orders = wc_get_orders(['meta_key' => '_walletgate_id', 'meta_value' => $order['id'], 'limit' => 1]);
        return $orders[0] ?? null;
    };
    $gateway->onPaid(function (array $order) use ($find): void {
        $wc = $find($order);
        if (!$wc) {
            throw new RuntimeException('no WooCommerce order for this payment');
        }
        $wc->add_order_note(sprintf('walletgate: received %s %s on %s. %s', $order['received_amount'], $order['symbol'], $order['chain_name'], $order['explorer_url']));
        $wc->payment_complete($order['txids'][0] ?? $order['address']);
    });
    $gateway->onDetected(function (array $order) use ($find): void {
        $find($order)?->add_order_note('walletgate: payment seen, waiting for confirmations.');
    });
    $gateway->onReview(function (array $order) use ($find): void {
        $find($order)?->update_status('on-hold', 'walletgate: needs your check: ' . $order['review_reason'] . '. Use the order actions to approve or reject.');
    });
    $gateway->onExpired(function (array $order) use ($find): void {
        $find($order)?->add_order_note('walletgate: the time to pay ran out. A late payment is still watched for 3 days.');
    });
    return $gateway;
}

add_filter('cron_schedules', function (array $schedules): array {
    $schedules['walletgate_minute'] = ['interval' => 60, 'display' => 'Every minute (walletgate)'];
    return $schedules;
});
register_activation_hook(__FILE__, function (): void {
    if (!wp_next_scheduled('walletgate_check_due')) {
        wp_schedule_event(time() + 60, 'walletgate_minute', 'walletgate_check_due');
    }
});
register_deactivation_hook(__FILE__, function (): void {
    wp_clear_scheduled_hook('walletgate_check_due');
});
add_action('walletgate_check_due', function (): void {
    walletgate_wc_gateway()?->checkDue();
});

function walletgate_wc_status(): void
{
    $id = sanitize_text_field(wp_unslash($_GET['id'] ?? ''));
    $key = sanitize_text_field(wp_unslash($_GET['key'] ?? ''));
    $wc = wc_get_order(wc_get_order_id_by_order_key($key));
    $gateway = walletgate_wc_gateway();
    if (!$wc || !$gateway || $wc->get_meta('_walletgate_id') !== $id) {
        wp_send_json(['error' => 'not found'], 404);
    }
    nocache_headers();
    wp_send_json($gateway->checkOrder($id));
}
add_action('wp_ajax_walletgate_status', 'walletgate_wc_status');
add_action('wp_ajax_nopriv_walletgate_status', 'walletgate_wc_status');

add_filter('woocommerce_order_actions', function (array $actions, $order = null): array {
    if ($order instanceof WC_Order && $order->get_meta('_walletgate_id')) {
        $actions['walletgate_approve'] = 'walletgate: approve this crypto payment';
        $actions['walletgate_reject'] = 'walletgate: reject this crypto payment';
    }
    return $actions;
}, 10, 2);
add_action('woocommerce_order_action_walletgate_approve', function (WC_Order $wc): void {
    $done = walletgate_wc_gateway()?->approve((string) $wc->get_meta('_walletgate_id'));
    $wc->add_order_note($done ? 'walletgate: payment approved.' : 'walletgate: this payment was not waiting for review.');
});
add_action('woocommerce_order_action_walletgate_reject', function (WC_Order $wc): void {
    $done = walletgate_wc_gateway()?->reject((string) $wc->get_meta('_walletgate_id'));
    if ($done) {
        $wc->update_status('failed', 'walletgate: payment rejected.');
    }
});

add_action('plugins_loaded', function (): void {
    if (!class_exists('WC_Payment_Gateway')) {
        return;
    }

    class WC_Gateway_Walletgate extends WC_Payment_Gateway
    {
        public function __construct()
        {
            $this->id = 'walletgate';
            $this->method_title = 'Crypto (walletgate)';
            $this->method_description = 'Customers pay in crypto straight to your own wallet. The server only holds public keys. Get them with the walletgate-tools setup tool on your own computer.';
            $this->has_fields = true;
            $this->init_form_fields();
            $this->init_settings();
            $this->title = $this->get_option('title', 'Crypto (USDT, USDC, BTC, ...)');
            $this->description = $this->get_option('description');
            add_action('woocommerce_update_options_payment_gateways_' . $this->id, [$this, 'process_admin_options']);
            add_action('woocommerce_thankyou_' . $this->id, [$this, 'thankyou']);
        }

        public function init_form_fields(): void
        {
            $text = fn ($title, $desc = '') => ['title' => $title, 'type' => 'text', 'description' => $desc, 'default' => ''];
            $this->form_fields = [
                'enabled' => ['title' => 'Enable', 'type' => 'checkbox', 'label' => 'Take crypto payments', 'default' => 'no'],
                'title' => ['title' => 'Title', 'type' => 'text', 'default' => 'Crypto (USDT, USDC, BTC, ...)'],
                'description' => ['title' => 'Description', 'type' => 'textarea', 'default' => 'Pay from your wallet or an exchange. You get the exact amount and address after placing the order.'],
                'evm_key' => $text('WALLETGATE_EVM_KEY', 'One key for every EVM chain (BNB Chain, Polygon, Base, Arbitrum, Ethereum...).'),
                'tron_key' => $text('WALLETGATE_TRON_KEY'),
                'btc_key' => $text('WALLETGATE_BTC_KEY', 'With its address type, e.g. p2wpkh:zpub...'),
                'ltc_key' => $text('WALLETGATE_LTC_KEY'),
                'ton_address' => $text('WALLETGATE_TON_ADDRESS', 'Your own TON wallet address, never an exchange deposit address.'),
                'chains' => $text('Chains (optional)', 'Which chains to offer and in what order, e.g. "tron bsc polygon base ton". Empty: all with a key.'),
                'coins' => $text('Coins (optional)', 'Only these coins, e.g. "usdttrc usdtbep usdcbase". Empty: all.'),
                'order_minutes' => $text('Minutes to pay', 'Default 120.'),
                'tolerance_percent' => $text('Tolerance %', 'How much short still counts (exchange fees). Default 1.'),
                'trongrid_key' => $text('TronGrid API key (optional)'),
                'toncenter_key' => $text('toncenter API key (optional)'),
            ];
        }

        public function admin_options(): void
        {
            parent::admin_options();
            $error = get_option('walletgate_setup_error');
            if ($error) {
                echo '<div class="notice notice-error inline"><p>' . nl2br(esc_html($error)) . '</p></div>';
            }
            $gateway = walletgate_wc_gateway();
            if ($gateway) {
                echo '<h3>Self-check</h3><p>Each address must be the <b>first</b> address of that coin in your wallet app. Don\'t take payments on a chain whose address doesn\'t match.</p><table class="widefat striped">';
                foreach ($gateway->selfCheck() as $row) {
                    echo '<tr><td>' . esc_html($row['label']) . '</td><td><code>' . esc_html($row['address']) . '</code></td></tr>';
                }
                echo '</table>';
                if (!wp_next_scheduled('walletgate_check_due')) {
                    echo '<p><b>WP-Cron is not scheduled.</b> Deactivate and activate the plugin, or add a real cron job.</p>';
                }
            }
        }

        public function is_available(): bool
        {
            return parent::is_available() && get_woocommerce_currency() === 'USD' && walletgate_wc_gateway()?->enabled();
        }

        public function payment_fields(): void
        {
            if ($this->description) {
                echo wpautop(wp_kses_post($this->description));
            }
            echo '<select name="walletgate_coin" required>';
            foreach (walletgate_wc_gateway()?->listChains() ?? [] as $chain) {
                echo '<optgroup label="' . esc_attr($chain['name']) . '">';
                foreach ($chain['coins'] as $coin) {
                    echo '<option value="' . esc_attr($coin['id']) . '">' . esc_html("{$coin['symbol']} on {$chain['name']}") . '</option>';
                }
                echo '</optgroup>';
            }
            echo '</select>';
        }

        public function process_payment($order_id): array
        {
            $wc = wc_get_order($order_id);
            $gateway = walletgate_wc_gateway();
            $coin = sanitize_text_field(wp_unslash($_POST['walletgate_coin'] ?? ''));
            try {
                if (!$gateway) {
                    throw new RuntimeException('crypto payments are not set up');
                }
                $order = $gateway->createOrder($wc->get_total(), $coin, 'wc:' . $order_id, 'wc:' . ($wc->get_customer_id() ?: $wc->get_billing_email()));
            } catch (Throwable $e) {
                wc_add_notice('Crypto payment could not start: ' . esc_html($e->getMessage()), 'error');
                return ['result' => 'failure'];
            }
            $wc->update_meta_data('_walletgate_id', $order['id']);
            $wc->update_status('pending', sprintf('walletgate: waiting for %s %s to %s%s', $order['amount'], $order['symbol'], $order['address'], $order['memo'] ? " with memo {$order['memo']}" : ''));
            $wc->save();
            WC()->cart->empty_cart();
            return ['result' => 'success', 'redirect' => $this->get_return_url($wc)];
        }

        public function thankyou($order_id): void
        {
            $wc = wc_get_order($order_id);
            $order = walletgate_wc_gateway()?->getOrder((string) $wc->get_meta('_walletgate_id'));
            if (!$order) {
                return;
            }
            wp_enqueue_script('walletgate-widget', plugins_url('walletgate-widget.js', __FILE__), [], '0.1.0', true);
            $status = add_query_arg(['action' => 'walletgate_status', 'id' => $order['id'], 'key' => $wc->get_order_key()], admin_url('admin-ajax.php'));
            echo '<div id="walletgate-pay"></div>';
            wp_add_inline_script('walletgate-widget', 'WalletgateWidget.mount("#walletgate-pay", {order: ' . wp_json_encode($order) . ', statusUrl: ' . wp_json_encode($status) . '});');
        }
    }

    add_filter('woocommerce_payment_gateways', function (array $gateways): array {
        $gateways[] = 'WC_Gateway_Walletgate';
        return $gateways;
    });
});
