<?php

declare(strict_types=1);

namespace Selfpay;

class SelfpayError extends \RuntimeException
{
}

class ConfigError extends SelfpayError
{
}

class OrderError extends SelfpayError
{
}

class LimitError extends SelfpayError
{
}

class ChainError extends SelfpayError
{
}

class PriceError extends SelfpayError
{
}

class TagTaken extends SelfpayError
{
}
