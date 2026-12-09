export class WalletgateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}
export class ConfigError extends WalletgateError {}
export class OrderError extends WalletgateError {}
export class LimitError extends WalletgateError {}
export class ChainError extends WalletgateError {}
export class PriceError extends WalletgateError {}
export class TagTaken extends WalletgateError {}
