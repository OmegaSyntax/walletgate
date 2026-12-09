<?php

use Illuminate\Support\Facades\Schedule;
use Selfpay\Gateway;

Schedule::call(fn () => app(Gateway::class)->checkDue())->everyMinute()->name('selfpay')->withoutOverlapping();
