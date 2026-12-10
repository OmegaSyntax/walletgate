import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface Family {
  model: "A" | "B";
  kind: string;
  env: string;
  label: string;
  coin_type?: number;
  hrp?: string;
  cashaddr?: string;
  p2pkh?: number;
  p2sh?: number;
  types?: string[];
  memo_kind?: string;
}

export interface Chain {
  id: string;
  name: string;
  short: string;
  family: string;
  reader: string;
  tier: number;
  endpoints: string[];
  confirmations: number;
  explorer: string;
  eta: string;
  uri: string;
  link?: string;
  chain_id?: number;
  gas?: string;
  l1_fee?: string;
  confirm_tag?: string;
  api_key?: string;
  keyed_endpoint?: string;
}

export interface Coin {
  id: string;
  symbol: string;
  chain: string;
  decimals: number;
  places: number;
  contract?: string;
  stable?: boolean;
  price?: Record<string, string>;
  name?: string;
  uri?: string;
  link?: string;
}

export const DATA_DIR = [join(__dirname, "..", "data"), join(__dirname, "..", "..", "data")].find((d) => existsSync(join(d, "chains.json")))!;
export const DATA = JSON.parse(readFileSync(join(DATA_DIR, "chains.json"), "utf8"));
export const FAMILIES: Record<string, Family> = DATA.families;
export const KEY_VERSIONS: Record<string, string> = DATA.key_versions;
export const DEFAULT_ORDER: string[] = DATA.default_order;
export const CHAINS: Record<string, Chain> = Object.fromEntries(DATA.chains.map((c: Chain) => [c.id, c]));
export const COINS: Record<string, Coin> = Object.fromEntries(DATA.coins.map((c: Coin) => [c.id, c]));

export const modelOf = (chain: Chain) => FAMILIES[chain.family].model;
export const memoKindOf = (chain: Chain) => FAMILIES[chain.family].memo_kind ?? "";
