import { createHash, createHmac } from "node:crypto";

export const P = 2n ** 256n - 2n ** 32n - 977n;
export const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
export type Point = [bigint, bigint] | null;
export const G: Point = [
  0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n,
  0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n,
];

const mod = (a: bigint, m = P) => ((a % m) + m) % m;

export function modInv(a: bigint, m = P): bigint {
  let [r0, r1] = [mod(a, m), m];
  let [s0, s1] = [1n, 0n];
  while (r1 !== 0n) {
    const q = r0 / r1;
    [r0, r1] = [r1, r0 - q * r1];
    [s0, s1] = [s1, s0 - q * s1];
  }
  if (r0 !== 1n) throw new Error("not invertible");
  return mod(s0, m);
}

export function modPow(base: bigint, exp: bigint, m = P): bigint {
  let result = 1n;
  base = mod(base, m);
  while (exp > 0n) {
    if (exp & 1n) result = (result * base) % m;
    base = (base * base) % m;
    exp >>= 1n;
  }
  return result;
}

export function pointAdd(a: Point, b: Point): Point {
  if (a === null) return b;
  if (b === null) return a;
  let lam: bigint;
  if (a[0] === b[0]) {
    if (mod(a[1] + b[1]) === 0n) return null;
    lam = mod(3n * a[0] * a[0] * modInv(2n * a[1]));
  } else {
    lam = mod((b[1] - a[1]) * modInv(b[0] - a[0]));
  }
  const x = mod(lam * lam - a[0] - b[0]);
  return [x, mod(lam * (a[0] - x) - a[1])];
}

type Jacobian = [bigint, bigint, bigint];
const INFINITY: Jacobian = [0n, 1n, 0n];

function jDouble([x, y, z]: Jacobian): Jacobian {
  if (z === 0n || y === 0n) return INFINITY;
  const yy = mod(y * y);
  const s = mod(4n * x * yy);
  const m = mod(3n * x * x);
  const x3 = mod(m * m - 2n * s);
  return [x3, mod(m * (s - x3) - 8n * yy * yy), mod(2n * y * z)];
}

function jAddAffine(a: Jacobian, [x2, y2]: [bigint, bigint]): Jacobian {
  const [x1, y1, z1] = a;
  if (z1 === 0n) return [x2, y2, 1n];
  const z1z1 = mod(z1 * z1);
  const h = mod(x2 * z1z1 - x1);
  const r = mod(y2 * z1 * z1z1 - y1);
  if (h === 0n) return r === 0n ? jDouble(a) : INFINITY;
  const hh = mod(h * h);
  const hhh = mod(h * hh);
  const v = mod(x1 * hh);
  const x3 = mod(r * r - hhh - 2n * v);
  return [x3, mod(r * (v - x3) - y1 * hhh), mod(z1 * h)];
}

function toAffine([x, y, z]: Jacobian): Point {
  if (z === 0n) return null;
  const zi = modInv(z);
  const zi2 = mod(zi * zi);
  return [mod(x * zi2), mod(y * zi2 * zi)];
}

let gPowers: [bigint, bigint][] | null = null;

function generatorPowers(): [bigint, bigint][] {
  if (!gPowers) {
    gPowers = [];
    let q: Jacobian = [G![0], G![1], 1n];
    for (let i = 0; i < 256; i++) {
      gPowers.push(toAffine(q) as [bigint, bigint]);
      q = jDouble(q);
    }
  }
  return gPowers;
}

export function pointMul(k: bigint, point: Point = G): Point {
  if (point === null || k === 0n) return null;
  let acc = INFINITY;
  if (point === G || (point[0] === G![0] && point[1] === G![1])) {
    const powers = generatorPowers();
    for (let i = 0; k > 0n; i++, k >>= 1n) if (k & 1n) acc = jAddAffine(acc, powers[i]);
    return toAffine(acc);
  }
  const bits = k.toString(2);
  for (const bit of bits) {
    acc = jDouble(acc);
    if (bit === "1") acc = jAddAffine(acc, point);
  }
  return toAffine(acc);
}

export function bytesToBig(b: Uint8Array): bigint {
  return b.length ? BigInt("0x" + Buffer.from(b).toString("hex")) : 0n;
}

export function bigToBytes(n: bigint, length: number): Buffer {
  return Buffer.from(n.toString(16).padStart(length * 2, "0"), "hex");
}

export function lift(pub: Uint8Array): [bigint, bigint] {
  if (pub.length !== 33 || (pub[0] !== 2 && pub[0] !== 3)) throw new Error("not a compressed public key");
  const x = bytesToBig(pub.subarray(1));
  const y2 = mod(x * x * x + 7n);
  let y = modPow(y2, (P + 1n) / 4n);
  if (x >= P || mod(y * y) !== y2) throw new Error("public key is not on the curve");
  if ((y & 1n) !== BigInt(pub[0] & 1)) y = P - y;
  return [x, y];
}

export function serialize(point: [bigint, bigint], compressed = true): Buffer {
  const [x, y] = point;
  if (compressed) return Buffer.concat([Buffer.from([2 + Number(y & 1n)]), bigToBytes(x, 32)]);
  return Buffer.concat([Buffer.from([4]), bigToBytes(x, 32), bigToBytes(y, 32)]);
}

export const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest();
export const sha256d = (data: Uint8Array) => sha256(sha256(data));
export const hmacSha512 = (key: Uint8Array, data: Uint8Array) => createHmac("sha512", key).update(data).digest();

const RMD_ML = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 7, 4, 13, 1, 10, 6, 15, 3, 12, 0, 9, 5, 2, 14, 11, 8, 3, 10, 14, 4, 9, 15, 8, 1, 2, 7, 0, 6, 13, 11, 5, 12, 1, 9, 11, 10, 0, 8, 12, 4, 13, 3, 7, 15, 14, 5, 6, 2, 4, 0, 5, 9, 7, 12, 2, 10, 14, 1, 3, 8, 11, 6, 15, 13];
const RMD_MR = [5, 14, 7, 0, 9, 2, 11, 4, 13, 6, 15, 8, 1, 10, 3, 12, 6, 11, 3, 7, 0, 13, 5, 10, 14, 15, 8, 12, 4, 9, 1, 2, 15, 5, 1, 3, 7, 14, 6, 9, 11, 8, 12, 2, 10, 0, 4, 13, 8, 6, 4, 1, 3, 11, 15, 0, 5, 12, 2, 13, 9, 7, 10, 14, 12, 15, 10, 4, 1, 5, 8, 7, 6, 2, 13, 14, 0, 3, 9, 11];
const RMD_RL = [11, 14, 15, 12, 5, 8, 7, 9, 11, 13, 14, 15, 6, 7, 9, 8, 7, 6, 8, 13, 11, 9, 7, 15, 7, 12, 15, 9, 11, 7, 13, 12, 11, 13, 6, 7, 14, 9, 13, 15, 14, 8, 13, 6, 5, 12, 7, 5, 11, 12, 14, 15, 14, 15, 9, 8, 9, 14, 5, 6, 8, 6, 5, 12, 9, 15, 5, 11, 6, 8, 13, 12, 5, 12, 13, 14, 11, 8, 5, 6];
const RMD_RR = [8, 9, 9, 11, 13, 15, 15, 5, 7, 7, 8, 11, 14, 14, 12, 6, 9, 13, 15, 7, 12, 8, 9, 11, 7, 7, 12, 7, 6, 15, 13, 11, 9, 7, 15, 11, 8, 6, 6, 14, 12, 13, 5, 14, 13, 13, 7, 5, 15, 5, 8, 11, 14, 14, 6, 14, 6, 9, 12, 9, 12, 5, 15, 8, 8, 5, 12, 9, 12, 5, 14, 6, 8, 13, 6, 5, 15, 13, 11, 11];
const RMD_KL = [0, 0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xa953fd4e];
const RMD_KR = [0x50a28be6, 0x5c4dd124, 0x6d703ef3, 0x7a6d76e9, 0];

function rmdF(x: number, y: number, z: number, i: number): number {
  if (i === 0) return x ^ y ^ z;
  if (i === 1) return (x & y) | (~x & z);
  if (i === 2) return (x | ~y) ^ z;
  if (i === 3) return (x & z) | (y & ~z);
  return x ^ (y | ~z);
}

const rol32 = (x: number, n: number) => ((x << n) | (x >>> (32 - n))) >>> 0;

export function ripemd160Js(data: Uint8Array): Buffer {
  const h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  const bitLen = data.length * 8;
  const padLen = (data.length + 9 + 63) & ~63;
  const msg = Buffer.alloc(padLen);
  Buffer.from(data).copy(msg);
  msg[data.length] = 0x80;
  msg.writeUInt32LE(bitLen >>> 0, padLen - 8);
  msg.writeUInt32LE(Math.floor(bitLen / 2 ** 32), padLen - 4);
  for (let off = 0; off < padLen; off += 64) {
    const x = Array.from({ length: 16 }, (_, i) => msg.readUInt32LE(off + 4 * i));
    let [al, bl, cl, dl, el] = h;
    let [ar, br, cr, dr, er] = h;
    for (let j = 0; j < 80; j++) {
      const rnd = j >> 4;
      let t = (rol32((al + rmdF(bl, cl, dl, rnd) + x[RMD_ML[j]] + RMD_KL[rnd]) >>> 0, RMD_RL[j]) + el) >>> 0;
      [al, el, dl, cl, bl] = [el, dl, rol32(cl, 10), bl, t];
      t = (rol32((ar + rmdF(br, cr, dr, 4 - rnd) + x[RMD_MR[j]] + RMD_KR[rnd]) >>> 0, RMD_RR[j]) + er) >>> 0;
      [ar, er, dr, cr, br] = [er, dr, rol32(cr, 10), br, t];
    }
    const t = (h[1] + cl + dr) >>> 0;
    h[1] = (h[2] + dl + er) >>> 0;
    h[2] = (h[3] + el + ar) >>> 0;
    h[3] = (h[4] + al + br) >>> 0;
    h[4] = (h[0] + bl + cr) >>> 0;
    h[0] = t;
  }
  const out = Buffer.alloc(20);
  h.forEach((v, i) => out.writeUInt32LE(v, 4 * i));
  return out;
}

export function ripemd160(data: Uint8Array): Buffer {
  try {
    return createHash("ripemd160").update(data).digest();
  } catch {
    return ripemd160Js(data);
  }
}

export const hash160 = (data: Uint8Array) => ripemd160(sha256(data));

const KECCAK_RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];
const KECCAK_ROT = [
  [0, 36, 3, 41, 18],
  [1, 44, 10, 45, 2],
  [62, 6, 43, 15, 61],
  [28, 55, 25, 21, 56],
  [27, 20, 39, 8, 14],
];
const M64 = (1n << 64n) - 1n;
const rol64 = (x: bigint, n: number) => (n ? ((x << BigInt(n)) | (x >> BigInt(64 - n))) & M64 : x);

function keccakF(a: bigint[]): bigint[] {
  for (const rc of KECCAK_RC) {
    const c = [0, 1, 2, 3, 4].map((x) => a[x] ^ a[x + 5] ^ a[x + 10] ^ a[x + 15] ^ a[x + 20]);
    const d = [0, 1, 2, 3, 4].map((x) => c[(x + 4) % 5] ^ rol64(c[(x + 1) % 5], 1));
    a = a.map((v, i) => v ^ d[i % 5]);
    const b = new Array<bigint>(25).fill(0n);
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) b[y + 5 * ((2 * x + 3 * y) % 5)] = rol64(a[x + 5 * y], KECCAK_ROT[x][y]);
    a = b.map((v, i) => v ^ (~b[((i + 1) % 5) + 5 * Math.floor(i / 5)] & M64 & b[((i + 2) % 5) + 5 * Math.floor(i / 5)]));
    a[0] ^= rc;
  }
  return a;
}

export function keccak256(data: Uint8Array): Buffer {
  const rate = 136;
  const len = data.length + 1;
  const total = len + ((rate - (len % rate)) % rate);
  const msg = Buffer.alloc(total);
  Buffer.from(data).copy(msg);
  msg[data.length] = 0x01;
  msg[total - 1] |= 0x80;
  let state = new Array<bigint>(25).fill(0n);
  for (let off = 0; off < total; off += rate) {
    for (let i = 0; i < rate / 8; i++) state[i] ^= msg.readBigUInt64LE(off + 8 * i);
    state = keccakF(state);
  }
  const out = Buffer.alloc(32);
  for (let i = 0; i < 4; i++) out.writeBigUInt64LE(state[i], 8 * i);
  return out;
}

export const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function b58encode(data: Uint8Array): string {
  let n = bytesToBig(data);
  let out = "";
  while (n > 0n) {
    out = B58[Number(n % 58n)] + out;
    n /= 58n;
  }
  let zeros = 0;
  while (zeros < data.length && data[zeros] === 0) zeros++;
  return "1".repeat(zeros) + out;
}

export function b58decode(text: string): Buffer {
  let n = 0n;
  for (const ch of text) {
    const i = B58.indexOf(ch);
    if (i < 0) throw new Error(`invalid character ${JSON.stringify(ch)}`);
    n = n * 58n + BigInt(i);
  }
  let zeros = 0;
  while (zeros < text.length && text[zeros] === "1") zeros++;
  const hex = n === 0n ? "" : n.toString(16);
  return Buffer.concat([Buffer.alloc(zeros), Buffer.from(hex.length % 2 ? "0" + hex : hex, "hex")]);
}

export const b58encodeCheck = (payload: Uint8Array) => b58encode(Buffer.concat([payload, sha256d(payload).subarray(0, 4)]));

export function b58decodeCheck(text: string): Buffer {
  const data = b58decode(text);
  const payload = data.subarray(0, data.length - 4);
  if (data.length < 5 || !sha256d(payload).subarray(0, 4).equals(data.subarray(data.length - 4))) {
    throw new Error("bad checksum, it was not copied correctly");
  }
  return payload;
}

const BECH32 = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

function polymod(values: number[]): number {
  const gen = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = (((chk & 0x1ffffff) << 5) ^ v) >>> 0;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk = (chk ^ gen[i]) >>> 0;
  }
  return chk;
}

export function toWords(data: Uint8Array): number[] {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  for (const byte of data) {
    acc = ((acc << 8) | byte) & 0xfff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out.push((acc >> bits) & 31);
    }
  }
  if (bits) out.push((acc << (5 - bits)) & 31);
  return out;
}

export function bech32Encode(hrp: string, words: number[], bech32m = false): string {
  const expanded = [...hrp].map((c) => c.charCodeAt(0) >> 5).concat([0], [...hrp].map((c) => c.charCodeAt(0) & 31));
  const mod_ = (polymod(expanded.concat(words, [0, 0, 0, 0, 0, 0])) ^ (bech32m ? 0x2bc830a3 : 1)) >>> 0;
  const checksum = [0, 1, 2, 3, 4, 5].map((i) => (mod_ >>> (5 * (5 - i))) & 31);
  return hrp + "1" + words.concat(checksum).map((d) => BECH32[d]).join("");
}

export const segwitAddress = (hrp: string, version: number, program: Uint8Array) =>
  bech32Encode(hrp, [version, ...toWords(program)], version > 0);

function cashaddrPolymod(values: number[]): bigint {
  const gen = [0x98f2bc8e61n, 0x79b76d99e2n, 0xf33e5fb3c4n, 0xae2eabe2a8n, 0x1e4f43e470n];
  let chk = 1n;
  for (const v of values) {
    const top = chk >> 35n;
    chk = ((chk & 0x07ffffffffn) << 5n) ^ BigInt(v);
    for (let i = 0; i < 5; i++) if ((top >> BigInt(i)) & 1n) chk ^= gen[i];
  }
  return chk ^ 1n;
}

export function cashaddr(prefix: string, version: number, payload: Uint8Array): string {
  const words = toWords(Buffer.concat([Buffer.from([version]), payload]));
  const mod_ = cashaddrPolymod([...prefix].map((ch) => ch.charCodeAt(0) & 31).concat([0], words, [0, 0, 0, 0, 0, 0, 0, 0]));
  const checksum = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => Number((mod_ >> BigInt(5 * (7 - i))) & 31n));
  return words.concat(checksum).map((d) => BECH32[d]).join("");
}

export function versionBytes(value: number): Buffer {
  const out: number[] = [];
  do {
    out.unshift(value & 0xff);
    value = Math.floor(value / 256);
  } while (value > 0);
  return Buffer.from(out);
}

const ED_P = 2n ** 255n - 19n;
const ED_D = ((-121665n * modPow(121666n, ED_P - 2n, ED_P)) % ED_P + ED_P) % ED_P;

export function ed25519OnCurve(raw: Uint8Array): boolean {
  if (raw.length !== 32) return false;
  let y = bytesToBig(Buffer.from(raw).reverse());
  const sign = y >> 255n;
  y &= (1n << 255n) - 1n;
  if (y >= ED_P) return false;
  const x2 = (((y * y - 1n) % ED_P + ED_P) % ED_P) * modPow((ED_D * y * y + 1n) % ED_P, ED_P - 2n, ED_P) % ED_P;
  if (x2 === 0n) return sign === 0n;
  return modPow(x2, (ED_P - 1n) / 2n, ED_P) === 1n;
}

export function taggedHash(tag: string, data: Uint8Array): Buffer {
  const t = sha256(Buffer.from(tag));
  return sha256(Buffer.concat([t, t, data]));
}

export function crc16(data: Uint8Array): number {
  let crc = 0;
  for (const byte of data) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
  }
  return crc;
}
