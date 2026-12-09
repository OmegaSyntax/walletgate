class SelfpayError(Exception):
    pass


class ConfigError(SelfpayError, ValueError):
    pass


class OrderError(SelfpayError, ValueError):
    pass


class LimitError(SelfpayError):
    pass


class ChainError(SelfpayError):
    pass


class PriceError(SelfpayError):
    pass
