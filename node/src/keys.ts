import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as c from "./crypto";
import { DATA_DIR, FAMILIES, KEY_VERSIONS } from "./chains";

export const TYPE_NAMES: Record<string, string> = {
  p2wpkh: "Native SegWit",
  p2tr: "Taproot",
  "p2sh-p2wpkh": "Nested SegWit",
  p2pkh: "Legacy",
};

export function taprootOutputKey(pub: Uint8Array): Buffer {
  let [x, y] = c.lift(pub);
  if (y & 1n) y = c.P - y;
  const tweak = c.bytesToBig(c.taggedHash("TapTweak", c.bigToBytes(x, 32)));
  const output = tweak < c.N ? c.pointAdd([x, y], c.pointMul(tweak)) : null;
  if (output === null) throw new Error("index gives no valid taproot key, skip it");
  return c.bigToBytes(output[0], 32);
}

function keccakAddress(pub: Uint8Array): Buffer {
  return c.keccak256(c.serialize(c.lift(pub), false).subarray(1)).subarray(12);
}

export function evmAddress(pub: Uint8Array): string {
  const hex = keccakAddress(pub).toString("hex");
  const digest = c.keccak256(Buffer.from(hex)).toString("hex");
  return "0x" + [...hex].map((ch, i) => (parseInt(digest[i], 16) >= 8 ? ch.toUpperCase() : ch)).join("");
}

export const tronAddress = (pub: Uint8Array) => c.b58encodeCheck(Buffer.concat([Buffer.from([0x41]), keccakAddress(pub)]));

export function utxoAddress(family: string, kind: string, pub: Uint8Array): string {
  const spec = FAMILIES[family];
  if (kind === "p2wpkh") return c.segwitAddress(spec.hrp!, 0, c.hash160(pub));
  if (kind === "p2tr") return c.segwitAddress(spec.hrp!, 1, taprootOutputKey(pub));
  if (kind === "p2sh-p2wpkh") {
    return c.b58encodeCheck(Buffer.concat([c.versionBytes(spec.p2sh!), c.hash160(Buffer.concat([Buffer.from([0, 0x14]), c.hash160(pub)]))]));
  }
  if (kind === "p2pkh") {
    if (spec.cashaddr) return c.cashaddr(spec.cashaddr, 0, c.hash160(pub));
    return c.b58encodeCheck(Buffer.concat([c.versionBytes(spec.p2pkh!), c.hash160(pub)]));
  }
  throw new Error(`unknown address type ${kind}`);
}

export function ckdPub(key: Buffer, chainCode: Buffer, index: number): [Buffer, Buffer] {
  if (!Number.isInteger(index) || index < 0 || index >= 2 ** 31) throw new Error("index out of range");
  const data = Buffer.alloc(37);
  key.copy(data);
  data.writeUInt32BE(index, 33);
  const digest = c.hmacSha512(chainCode, data);
  const tweak = c.bytesToBig(digest.subarray(0, 32));
  const child = tweak < c.N ? c.pointAdd(c.pointMul(tweak), c.lift(key)) : null;
  if (child === null) throw new Error(`index ${index} gives no valid key, skip it`);
  return [c.serialize(child), digest.subarray(32)];
}

export interface Account {
  model: "A" | "B";
  family: string;
  kind: string;
  label: string;
  id: string;
  address(index?: number): string;
}

export class AccountKey implements Account {
  readonly model = "A" as const;
  readonly family: string;
  readonly kind: string;
  readonly label: string;
  readonly id: string;
  private chainCode: Buffer;
  private key: Buffer;
  private receive: [Buffer, Buffer] | null = null;

  constructor(text: string, family: string) {
    if (!FAMILIES[family] || FAMILIES[family].model !== "A") throw new Error(`unknown key family ${family}`);
    text = String(text ?? "").trim();
    if (text.split(/\s+/).length >= 12) {
      throw new Error("this looks like a recovery phrase. Never put it on the server, use the account xpub from the setup tool");
    }
    const cut = text.lastIndexOf(":");
    let kind = cut >= 0 ? text.slice(0, cut).trim().toLowerCase() : "";
    const xpub = cut >= 0 ? text.slice(cut + 1).trim() : text;
    let raw: Buffer;
    try {
      raw = c.b58decodeCheck(xpub);
    } catch (e) {
      throw new Error(`not an extended public key: ${(e as Error).message}`);
    }
    if (raw.length !== 78) throw new Error("not an extended public key (xpub/zpub)");
    const key = raw.subarray(45);
    if (key[0] === 0) {
      throw new Error("this is a PRIVATE key (xprv/zprv). Never put it on the server, use the matching xpub/zpub instead");
    }
    c.lift(key);
    const spec = FAMILIES[family];
    this.family = family;
    if (spec.kind === "utxo") {
      kind = kind || KEY_VERSIONS[raw.subarray(0, 4).toString("hex")] || "p2pkh";
      if (!spec.types!.includes(kind)) {
        throw new Error(`unknown address type ${JSON.stringify(kind)} for ${family}, use one of: ${spec.types!.join(", ")}`);
      }
      this.kind = kind;
      this.label = spec.types!.length === 1 ? spec.label : `${spec.label} (${TYPE_NAMES[kind]})`;
    } else {
      if (kind) throw new Error("only BTC and LTC keys take an address type prefix");
      this.kind = spec.kind;
      this.label = spec.label;
    }
    this.chainCode = Buffer.from(raw.subarray(13, 45));
    this.key = Buffer.from(key);
    this.id = c.sha256(raw.subarray(13)).toString("hex").slice(0, 12);
  }

  child(index: number): Buffer {
    if (!this.receive) this.receive = ckdPub(this.key, this.chainCode, 0);
    return ckdPub(this.receive[0], this.receive[1], index)[0];
  }

  address(index = 0): string {
    const pub = this.child(index);
    if (this.kind === "evm") return evmAddress(pub);
    if (this.kind === "tron") return tronAddress(pub);
    return utxoAddress(this.family, this.kind, pub);
  }
}

export function tonParse(text: string): { workchain: number; account: Buffer; bounceable: boolean | null } {
  text = String(text ?? "").trim();
  if (text.includes(":")) {
    const [wc, hex] = [text.slice(0, text.indexOf(":")), text.slice(text.indexOf(":") + 1)];
    if (!/^-?\d+$/.test(wc) || !/^[0-9a-fA-F]*$/.test(hex) || hex.length % 2) throw new Error("this is not a TON address");
    if (hex.length !== 64) throw new Error("a raw TON address has 64 hex characters after the colon");
    return { workchain: parseInt(wc, 10), account: Buffer.from(hex, "hex"), bounceable: null };
  }
  if (text.length !== 48) throw new Error("a TON address has 48 characters");
  if (!/^[A-Za-z0-9_\-+/]+$/.test(text)) throw new Error("this is not a TON address");
  const raw = Buffer.from(text.replace(/\+/g, "-").replace(/\//g, "_"), "base64url");
  if (raw.length !== 36 || c.crc16(raw.subarray(0, 34)) !== raw.readUInt16BE(34)) {
    throw new Error("bad checksum, the address was not copied correctly");
  }
  if (raw[0] & 0x80) throw new Error("this is a testnet address");
  if (raw[0] !== 0x11 && raw[0] !== 0x51) throw new Error("this is not a TON wallet address");
  return { workchain: raw[1] > 127 ? raw[1] - 256 : raw[1], account: Buffer.from(raw.subarray(2, 34)), bounceable: raw[0] === 0x11 };
}

export function tonFriendly(workchain: number, account: Buffer, bounceable = false): string {
  const body = Buffer.concat([Buffer.from([bounceable ? 0x11 : 0x51, workchain & 0xff]), account]);
  const crc = Buffer.alloc(2);
  crc.writeUInt16BE(c.crc16(body));
  return Buffer.concat([body, crc]).toString("base64url");
}

export function tonRaw(text: string): string {
  const { workchain, account } = tonParse(text);
  return `${workchain}:${account.toString("hex")}`;
}

export class TonAddress implements Account {
  readonly model = "B" as const;
  readonly family = "ton";
  readonly kind = "ton";
  readonly label = "TON";
  readonly raw: string;
  readonly friendly: string;
  readonly id: string;

  constructor(text: string) {
    const { workchain, account } = tonParse(text);
    if (workchain !== 0) throw new Error("use your normal wallet address (workchain 0)");
    this.raw = `0:${account.toString("hex")}`;
    this.friendly = tonFriendly(0, account);
    this.id = c.sha256(Buffer.from(this.raw)).toString("hex").slice(0, 12);
  }

  address(): string {
    return this.friendly;
  }
}

export const loadVectors = () => JSON.parse(readFileSync(join(DATA_DIR, "vectors.json"), "utf8"));

let passed = false;

export function selftest(vectors = loadVectors()): void {
  const fns: Record<string, (d: Uint8Array) => Buffer> = { keccak256: c.keccak256, ripemd160: c.ripemd160Js, hash160: c.hash160 };
  for (const item of vectors.hashes) {
    if (fns[item.fn](Buffer.from(item.hex, "hex")).toString("hex") !== item.out) throw new Error(`${item.fn} self-test failed`);
  }
  for (const item of vectors.keys) {
    const account = new AccountKey(item.key, item.family);
    if (account.kind !== item.kind || account.id !== item.account_id) throw new Error(`${item.family} ${item.kind} key self-test failed`);
    for (const [index, address] of Object.entries(item.addresses)) {
      if (account.address(Number(index)) !== address) throw new Error(`${item.family} ${item.kind} address self-test failed at index ${index}`);
    }
  }
  for (const item of vectors.ton.forms) {
    const parsed = tonParse(item.friendly);
    if (`${parsed.workchain}:${parsed.account.toString("hex")}` !== item.raw || tonFriendly(parsed.workchain, parsed.account, !!parsed.bounceable) !== item.friendly) {
      throw new Error(`TON address self-test failed for ${item.friendly}`);
    }
  }
}

export function ensureSelftest(): void {
  if (!passed) {
    selftest();
    passed = true;
  }
}

export const SOLANA_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const SOLANA_ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

export function solanaTokenAccount(owner: string, mint: string): string {
  const seeds = Buffer.concat([c.b58decode(owner), c.b58decode(SOLANA_TOKEN_PROGRAM), c.b58decode(mint)]);
  const tail = Buffer.concat([c.b58decode(SOLANA_ATA_PROGRAM), Buffer.from("ProgramDerivedAddress")]);
  for (let bump = 255; bump >= 0; bump--) {
    const digest = c.sha256(Buffer.concat([seeds, Buffer.from([bump]), tail]));
    if (!c.ed25519OnCurve(digest)) return c.b58encode(digest);
  }
  throw new Error("no token account address for this owner and mint");
}

export class SolanaAddress implements Account {
  readonly model = "B" as const;
  readonly family = "solana";
  readonly kind = "solana";
  readonly label = "Solana";
  readonly text: string;
  readonly id: string;

  constructor(text: string) {
    text = String(text ?? "").trim();
    if (text.split(/\s+/).length >= 12) {
      throw new Error("this looks like a recovery phrase. Never put it on the server, use your wallet's address");
    }
    let raw: Buffer;
    try {
      raw = c.b58decode(text);
    } catch {
      throw new Error("not a Solana address");
    }
    if (raw.length === 64) {
      throw new Error("this is a PRIVATE key. Never put it on the server, use the address from your wallet's Receive screen");
    }
    if (raw.length !== 32) throw new Error("not a Solana address (it must be 32 bytes)");
    if (!c.ed25519OnCurve(raw)) {
      throw new Error("this is not a wallet address (maybe a token account). Use the address from your wallet's Receive screen");
    }
    this.text = c.b58encode(raw);
    this.id = c.sha256(raw).toString("hex").slice(0, 12);
  }

  address(): string {
    return this.text;
  }
}
