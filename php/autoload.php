<?php

declare(strict_types=1);

foreach (['errors', 'BigMath', 'Crypto', 'Chains', 'Amounts', 'Keys', 'Http', 'Readers', 'Rates', 'Store', 'Gateway'] as $file) {
    require_once __DIR__ . "/src/$file.php";
}
