<?php

use Illuminate\Http\Request;
use Illuminate\Support\Facades\Route;
use Walletgate\Gateway;
use Walletgate\WalletgateError;

Route::post('/checkout', function (Request $request, Gateway $gateway) {
    $request->validate(['coin' => 'required|string|max:20']);
    try {
        $order = $gateway->createOrder(usd: 4, coin: (string) $request->input('coin'), ref: 'plan:month', customerId: $request->user()?->id);
    } catch (WalletgateError $e) {
        return back()->withErrors(['coin' => $e->getMessage()]);
    }
    return redirect("/pay/{$order['id']}");
});

Route::get('/pay/{id}', function (string $id, Gateway $gateway) {
    $order = $gateway->getOrder($id) ?? abort(404);
    return view('pay', ['order' => $order]);
});

Route::get('/api/walletgate/{id}', function (string $id, Gateway $gateway) {
    return response()->json($gateway->checkOrder($id) ?? abort(404))->header('Cache-Control', 'no-store');
})->middleware('throttle:30,1');
