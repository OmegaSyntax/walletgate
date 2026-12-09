<?php

use Illuminate\Support\Facades\Schedule;
use Walletgate\Gateway;

Schedule::call(fn () => app(Gateway::class)->checkDue())->everyMinute()->name('walletgate')->withoutOverlapping();
