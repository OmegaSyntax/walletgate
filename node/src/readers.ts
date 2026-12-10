import * as c from "./crypto";
import { Chain, Coin, FAMILIES } from "./chains";
import { ChainError } from "./errors";
import { SOLANA_TOKEN_PROGRAM, solanaTokenAccount, tonRaw } from "./keys";

export { SOLANA_TOKEN_PROGRAM };

export const TON_LOOKBACK = 5 * 86400;
export const TAG_CACHE_SECONDS = 15;
export const RATE_LIMIT_PAUSE = 1.5;
const INTERNAL_TRANSFER = "0x178d4519";
const SOLANA_TX_CACHE = 5000;

export interface Seen {
  total: bigint;
  confirmed: bigint;
  txids: string[];
}

export type FetchJson = (url: string, body?: unknown, headers?: Record<string, string>) => Promise<any>;
export type FetchText = (url: string, headers?: Record<string, string>) => Promise<string>;
export type Logger = { warn(...args: unknown[]): void; info?(...args: unknown[]): void; error?(...args: unknown[]): void };

const seen = (total = 0n, confirmed = 0n, txids: string[] = []): Seen => ({ total, confirmed, txids });

export const httpJson: FetchJson = async (url, body, headers) => {
  const response = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: { "User-Agent": "walletgate/0.1", Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${new URL(url).host}`);
  const text = await response.text();
  return text.trim() ? JSON.parse(text) : null;
};

export const httpText: FetchText = async (url, headers) => {
  const response = await fetch(url, { headers: { "User-Agent": "walletgate/0.1", ...headers }, signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${new URL(url).host}`);
  return response.text();
};

export const memoMatches = (comment: unknown, memo: string | null | undefined) =>
  !!memo && String(comment ?? "").replace(/[^0-9]/g, "") === memo;

function commentOf(payload: any): string {
  if (payload && typeof payload === "object") {
    if (payload["@type"] === "text_comment") return String(payload.text ?? payload.comment ?? "");
    for (const value of Object.values(payload)) {
      const found = commentOf(value);
      if (found) return found;
    }
  }
  return "";
}

export class Readers {
  private cache = new Map<string, [number, any]>();
  private solanaTxs = new Map<string, any>();

  constructor(
    private apiKeys: Record<string, string | undefined> = {},
    private json: FetchJson = httpJson,
    private text: FetchText = httpText,
    private clock: () => number = () => Math.floor(Date.now() / 1000),
    private log: Logger = console,
    private sleep: (seconds: number) => Promise<void> = (s) => new Promise((r) => setTimeout(r, s * 1000)),
  ) {}

  async read(chain: Chain, coin: Coin, address: string, memo: string | null = null, since = 0, reference: string | null = null): Promise<Seen> {
    switch (chain.reader) {
      case "explorer":
        return this.explorer(chain, coin, address);
      case "solana":
        return this.solana(chain, coin, address, memo, since, reference);
      case "esplora":
        return this.esplora(chain, address);
      case "evm":
        return this.evm(chain, coin, address);
      case "tron":
        return this.tron(chain, coin, address);
      case "ton":
        return coin.contract ? this.tonJetton(chain, coin, address, memo, since) : this.ton(chain, address, memo, since);
      default:
        throw new ChainError(`no reader for ${chain.reader}`);
    }
  }

  private async each<T>(chain: Chain, run: (url: string) => Promise<T>): Promise<T> {
    let error: unknown;
    for (const url of chain.endpoints) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          return await run(url.replace(/\/+$/, ""));
        } catch (e) {
          error = e;
          if (attempt === 0 && String((e as Error)?.message).includes("HTTP 429")) {
            await this.sleep(RATE_LIMIT_PAUSE);
            continue;
          }
          this.log.warn(`walletgate: ${chain.id} endpoint ${url} failed: ${(e as Error).message}`);
          break;
        }
      }
    }
    throw new ChainError(`every ${chain.id} endpoint failed, last error: ${(error as Error)?.message}`);
  }

  private headers(chain: Chain, url: string): Record<string, string> {
    const key = chain.api_key ? this.apiKeys[chain.api_key] : undefined;
    if (!key) return {};
    if (chain.reader === "tron" && url.includes("trongrid.io")) return { "TRON-PRO-API-KEY": key };
    if (chain.reader === "ton" && url.includes("toncenter.com")) return { "X-API-Key": key };
    return {};
  }

  private async cached<T>(key: string, load: () => Promise<T>, seconds = TAG_CACHE_SECONDS): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && this.clock() - hit[0] < seconds) return hit[1];
    const value = await load();
    this.cache.set(key, [this.clock(), value]);
    return value;
  }

  private esplora(chain: Chain, address: string): Promise<Seen> {
    return this.each(chain, async (base) => {
      const txs = await this.json(`${base}/address/${address}/txs`);
      let tip: number | null = null;
      const out = seen();
      for (const tx of txs) {
        const amount = tx.vout.filter((o: any) => o.scriptpubkey_address === address).reduce((s: bigint, o: any) => s + BigInt(o.value), 0n);
        if (!amount) continue;
        out.txids.push(tx.txid);
        out.total += amount;
        if (tx.status?.confirmed) {
          if (tip === null) tip = parseInt((await this.text(`${base}/blocks/tip/height`)).trim(), 10);
          if (tip - tx.status.block_height + 1 >= chain.confirmations) out.confirmed += amount;
        }
      }
      return out;
    });
  }

  private explorer(chain: Chain, coin: Coin, address: string): Promise<Seen> {
    const prefix = FAMILIES[chain.family].cashaddr;
    return this.each(chain, async (endpoint) => {
      const found = /^([a-z0-9]+):(https?:\/\/.+)$/.exec(endpoint);
      if (!found) throw new ChainError(`write ${chain.id} endpoints as <kind>:<url>, e.g. 3xpl:https://sandbox-api.3xpl.com/zcash`);
      const kind = found[1];
      const base = found[2].replace(/\/+$/, "");
      let confirmed: bigint;
      let pending = 0n;
      if (kind === "bitcore") {
        const data = await this.json(`${base}/address/${address}/balance`);
        [confirmed, pending] = [BigInt(data.confirmed), BigInt(data.unconfirmed)];
      } else if (kind === "blockcypher") {
        const data = await this.json(`${base}/addrs/${address}/balance`);
        [confirmed, pending] = [BigInt(data.balance), BigInt(data.unconfirmed_balance)];
      } else if (kind === "dogechain") {
        const data = await this.json(`${base}/address/balance/${address}`);
        if (!data?.success) throw new ChainError(`dogechain: ${JSON.stringify(data)}`);
        [confirmed, pending] = [decimalUnits(data.confirmed, coin.decimals), decimalUnits(data.unconfirmed, coin.decimals)];
      } else if (kind === "haskoin") {
        const data = await this.json(`${base}/address/${prefix ? prefix + ":" : ""}${address}/balance`);
        [confirmed, pending] = [BigInt(data.confirmed), BigInt(data.unconfirmed)];
      } else if (kind === "3xpl") {
        const data = await this.json(`${base}/address/${address}?data=balances`);
        const balances = data?.data?.balances ?? {};
        confirmed = 0n;
        for (const module of Object.values<any>(balances)) for (const v of Object.values<any>(module)) confirmed += BigInt(v.balance ?? 0);
      } else {
        throw new ChainError(`unknown explorer kind ${JSON.stringify(kind)}, use bitcore, blockcypher, dogechain, haskoin or 3xpl`);
      }
      return seen(confirmed + (pending > 0n ? pending : 0n), confirmed);
    });
  }

  private async solana(chain: Chain, coin: Coin, address: string, memo: string | null, since: number, reference: string | null): Promise<Seen> {
    const account = coin.contract ? solanaTokenAccount(address, coin.contract) : address;
    const signatures: any[] = await this.cached(`sol-sigs:${account}`, () =>
      this.each(chain, (url) => this.rpc(url, "getSignaturesForAddress", [account, { limit: 100, commitment: "confirmed" }])));
    const out = seen();
    for (const item of signatures) {
      const signature = item.signature;
      const when = item.blockTime;
      if (out.txids.includes(signature) || item.err != null || (when != null && when < since - 300)) continue;
      const tx = await this.solanaTx(chain, signature);
      if (!tx || tx.meta?.err != null || !solanaMatches(tx, reference, memo)) continue;
      const value = solanaReceived(tx, address, coin);
      if (value <= 0n) continue;
      out.total += value;
      if (item.confirmationStatus === "finalized") out.confirmed += value;
      out.txids.push(signature);
    }
    return out;
  }

  private async solanaTx(chain: Chain, signature: string): Promise<any> {
    if (this.solanaTxs.has(signature)) return this.solanaTxs.get(signature);
    const tx = await this.each(chain, (url) =>
      this.rpc(url, "getTransaction", [signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 1, commitment: "confirmed" }]));
    if (tx) {
      if (this.solanaTxs.size >= SOLANA_TX_CACHE) this.solanaTxs.delete(this.solanaTxs.keys().next().value!);
      this.solanaTxs.set(signature, tx);
    }
    return tx;
  }

  private async rpc(url: string, method: string, params: unknown[]): Promise<any> {
    const data = await this.json(url, { jsonrpc: "2.0", id: 1, method, params });
    if (!data || data.error || !("result" in data)) throw new ChainError(`${method}: ${JSON.stringify(data?.error ?? data)}`);
    return data.result;
  }

  private evm(chain: Chain, coin: Coin, address: string): Promise<Seen> {
    return this.each(chain, async (url) => {
      const balance = async (block: string) => {
        if (coin.contract) {
          const call = { to: coin.contract, data: "0x70a08231" + address.slice(2).toLowerCase().padStart(64, "0") };
          return BigInt(await this.rpc(url, "eth_call", [call, block]));
        }
        return BigInt(await this.rpc(url, "eth_getBalance", [address, block]));
      };
      const total = await balance("latest");
      let confirmed: bigint;
      if (chain.confirm_tag) {
        confirmed = await balance(chain.confirm_tag);
      } else {
        const latest = Number(BigInt(await this.rpc(url, "eth_blockNumber", [])));
        confirmed = await balance("0x" + (latest - Math.max(chain.confirmations, 1) + 1).toString(16));
      }
      return seen(total, confirmed < total ? confirmed : total);
    });
  }

  private tron(chain: Chain, coin: Coin, address: string): Promise<Seen> {
    return this.each(chain, async (base) => {
      const headers = this.headers(chain, base);
      const balance = async (api: string): Promise<bigint> => {
        if (!coin.contract) {
          const data = await this.json(`${base}/${api}/getaccount`, { address, visible: true }, headers);
          return BigInt(data?.balance ?? 0);
        }
        const call = {
          owner_address: address,
          contract_address: coin.contract,
          function_selector: "balanceOf(address)",
          parameter: c.b58decodeCheck(address).subarray(1).toString("hex").padStart(64, "0"),
          visible: true,
        };
        const data = await this.json(`${base}/${api}/triggerconstantcontract`, call, headers);
        if (!data?.result?.result || !data.constant_result) throw new ChainError(`${api}: ${JSON.stringify(data)}`);
        return BigInt("0x" + (data.constant_result[0] || "0"));
      };
      const total = await balance("wallet");
      const confirmed = await balance("walletsolidity");
      return seen(total, confirmed < total ? confirmed : total);
    });
  }

  private tonTransactions(chain: Chain, account: string): Promise<any[]> {
    return this.each(chain, async (base) => {
      const query = new URLSearchParams({ account, limit: "256", sort: "desc", start_utime: String(this.clock() - TON_LOOKBACK) });
      return (await this.json(`${base}/transactions?${query}`, undefined, this.headers(chain, base))).transactions;
    });
  }

  private async ton(chain: Chain, address: string, memo: string | null, since: number): Promise<Seen> {
    const txs = await this.cached(`ton:${address}`, () => this.tonTransactions(chain, address));
    const out = seen();
    for (const tx of txs) {
      const msg = tx.in_msg ?? {};
      const decoded = msg.message_content?.decoded ?? {};
      if (
        (tx.now ?? 0) < since - 300 ||
        !msg.source ||
        msg.bounced ||
        (msg.bounce && tx.description?.aborted) ||
        decoded["@type"] !== "text_comment" ||
        !memoMatches(decoded.comment, memo)
      ) continue;
      const value = BigInt(msg.value ?? 0);
      out.total += value;
      if ((tx.finality ?? "finalized") === "finalized" && !tx.emulated) out.confirmed += value;
      out.txids.push(tx.hash);
    }
    return out;
  }

  private async jettonWallet(chain: Chain, owner: string, master: string): Promise<string | null> {
    const key = `jetton-wallet:${owner}:${master}`;
    if (this.cache.has(key)) return this.cache.get(key)![1];
    const ownerRaw = tonRaw(owner).toLowerCase();
    const masterRaw = tonRaw(master).toLowerCase();
    const wallet = await this.each(chain, async (base) => {
      const headers = this.headers(chain, base);
      const masters = await this.json(`${base}/jetton/masters?${new URLSearchParams({ address: master })}`, undefined, headers);
      const codeHash = (masters.jetton_masters ?? []).find((m: any) => String(m.address ?? "").toLowerCase() === masterRaw)?.jetton_wallet_code_hash;
      if (!codeHash) throw new ChainError("the jetton master is unknown to the indexer");
      const query = new URLSearchParams({ owner_address: owner, jetton_address: master, limit: "10" });
      const wallets = (await this.json(`${base}/jetton/wallets?${query}`, undefined, headers)).jetton_wallets ?? [];
      const found = wallets
        .filter((w: any) => String(w.jetton ?? "").toLowerCase() === masterRaw && String(w.owner ?? "").toLowerCase() === ownerRaw && w.code_hash === codeHash)
        .map((w: any) => w.address);
      if (found.length > 1) throw new ChainError("more than one jetton wallet claims this owner");
      return (found[0] as string) ?? null;
    });
    if (wallet) this.cache.set(key, [this.clock(), wallet]);
    return wallet;
  }

  private async tonJetton(chain: Chain, coin: Coin, address: string, memo: string | null, since: number): Promise<Seen> {
    const wallet = await this.jettonWallet(chain, address, coin.contract!);
    if (!wallet) return seen();
    const txs = await this.cached(`ton:${wallet}`, () => this.tonTransactions(chain, wallet));
    const out = seen();
    for (const tx of txs) {
      const msg = tx.in_msg ?? {};
      const decoded = msg.message_content?.decoded ?? {};
      const description = tx.description ?? {};
      if (
        (tx.now ?? 0) < since - 300 ||
        String(msg.opcode ?? "").toLowerCase() !== INTERNAL_TRANSFER ||
        decoded["@type"] !== "jetton_internal_transfer" ||
        msg.bounced ||
        description.aborted ||
        !description.compute_ph?.success ||
        !memoMatches(commentOf(decoded.forward_payload), memo)
      ) continue;
      const amount = decoded.amount;
      const value = BigInt(typeof amount === "object" && amount !== null ? amount.value : amount ?? 0);
      out.total += value;
      if ((tx.finality ?? "finalized") === "finalized" && !tx.emulated) out.confirmed += value;
      out.txids.push(tx.hash);
    }
    return out;
  }
}

function decimalUnits(text: unknown, decimals: number): bigint {
  const value = String(text ?? "0").trim();
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = value.replace(/^[-+]/, "").split(".");
  const units = BigInt(whole || "0") * 10n ** BigInt(decimals) + BigInt((fraction + "0".repeat(decimals)).slice(0, decimals) || "0");
  return negative ? -units : units;
}

const solanaKeys = (tx: any): string[] =>
  (tx?.transaction?.message?.accountKeys ?? []).map((k: any) => (typeof k === "string" ? k : k?.pubkey));

export function solanaMatches(tx: any, reference: string | null, memo: string | null): boolean {
  if (reference && solanaKeys(tx).includes(reference)) return true;
  if (!memo) return false;
  const inner = (tx?.meta?.innerInstructions ?? []).flatMap((group: any) => group.instructions ?? []);
  return [...(tx?.transaction?.message?.instructions ?? []), ...inner].some(
    (ins: any) => ins.program === "spl-memo" && typeof ins.parsed === "string" && memoMatches(ins.parsed, memo),
  );
}

export function solanaReceived(tx: any, owner: string, coin: Coin): bigint {
  const meta = tx?.meta ?? {};
  if (!coin.contract) {
    const i = solanaKeys(tx).indexOf(owner);
    return i < 0 ? 0n : BigInt(meta.postBalances[i]) - BigInt(meta.preBalances[i]);
  }
  const balances = (name: string) => {
    const out = new Map<number, bigint>();
    for (const b of meta[name] ?? []) {
      if (b.mint === coin.contract && b.owner === owner && (b.programId ?? SOLANA_TOKEN_PROGRAM) === SOLANA_TOKEN_PROGRAM) {
        out.set(b.accountIndex, BigInt(b.uiTokenAmount?.amount ?? 0));
      }
    }
    return out;
  };
  const before = balances("preTokenBalances");
  let total = 0n;
  for (const [i, amount] of balances("postTokenBalances")) total += amount - (before.get(i) ?? 0n);
  return total;
}
