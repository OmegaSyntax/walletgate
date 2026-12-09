<?php

declare(strict_types=1);

namespace Walletgate;

class WalletgateError extends \RuntimeException
{
}

class ConfigError extends WalletgateError
{
}

class OrderError extends WalletgateError
{
}

class LimitError extends WalletgateError
{
}

class ChainError extends WalletgateError
{
}

class PriceError extends WalletgateError
{
}

class TagTaken extends WalletgateError
{
}
