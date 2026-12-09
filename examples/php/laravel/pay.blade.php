<div id="pay"></div>
<script src="{{ asset('walletgate-widget.js') }}"></script>
<script>
  WalletgateWidget.mount("#pay", {
    order: @json($order),
    statusUrl: "{{ url('/api/walletgate/' . $order['id']) }}",
  });
</script>
