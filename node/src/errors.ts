export class SelfpayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}
export class ConfigError extends SelfpayError {}
export class OrderError extends SelfpayError {}
export class LimitError extends SelfpayError {}
export class ChainError extends SelfpayError {}
export class PriceError extends SelfpayError {}
export class TagTaken extends SelfpayError {}
