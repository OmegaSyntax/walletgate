class WalletgateError(Exception):
    pass


class ConfigError(WalletgateError, ValueError):
    pass


class OrderError(WalletgateError, ValueError):
    pass


class LimitError(WalletgateError):
    pass


class ChainError(WalletgateError):
    pass


class PriceError(WalletgateError):
    pass
