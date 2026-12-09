<div id="pay"></div>
<script src="{{ asset('selfpay-widget.js') }}"></script>
<script>
  SelfpayWidget.mount("#pay", {
    order: @json($order),
    statusUrl: "{{ url('/api/selfpay/' . $order['id']) }}",
  });
</script>
