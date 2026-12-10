/* ========================== 纯 JS 加密/编码工具 ========================== */

function utf8Bytes(str) {
  const src = String(str == null ? '' : str);
  const out = [];
  for (let i = 0; i < src.length; i++) {
    let cp = src.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < src.length) {
      const lo = src.charCodeAt(i + 1);
      if (lo >= 0xdc00 && lo <= 0xdfff) { cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00); i += 1; }
    }
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
  }
  return out;
}

function md5(str) {
  function add(x, y) { const lsw = (x & 0xffff) + (y & 0xffff); return (((lsw >> 16) + (x >> 16) + (y >> 16)) << 16) | (lsw & 0xffff); }
  function cmn(q, a, b, x, s, t) { a = add(add(a, q), add(x, t)); return add((a << s) | (a >>> (32 - s)), b); }
  function ff(a, b, c, d, x, s, t) { return cmn((b & c) | (~b & d), a, b, x, s, t); }
  function gg(a, b, c, d, x, s, t) { return cmn((b & d) | (c & ~d), a, b, x, s, t); }
  function hh(a, b, c, d, x, s, t) { return cmn(b ^ c ^ d, a, b, x, s, t); }
  function ii(a, b, c, d, x, s, t) { return cmn(c ^ (b | ~d), a, b, x, s, t); }
  function cycle(x, k) {
    let a = x[0], b = x[1], c = x[2], d = x[3];
    a = ff(a, b, c, d, k[0], 7, -680876936); d = ff(d, a, b, c, k[1], 12, -389564586);
    c = ff(c, d, a, b, k[2], 17, 606105819); b = ff(b, c, d, a, k[3], 22, -1044525330);
    a = ff(a, b, c, d, k[4], 7, -176418897); d = ff(d, a, b, c, k[5], 12, 1200080426);
    c = ff(c, d, a, b, k[6], 17, -1473231341); b = ff(b, c, d, a, k[7], 22, -45705983);
    a = ff(a, b, c, d, k[8], 7, 1770035416); d = ff(d, a, b, c, k[9], 12, -1958414417);
    c = ff(c, d, a, b, k[10], 17, -42063); b = ff(b, c, d, a, k[11], 22, -1990404162);
    a = ff(a, b, c, d, k[12], 7, 1804603682); d = ff(d, a, b, c, k[13], 12, -40341101);
    c = ff(c, d, a, b, k[14], 17, -1502002290); b = ff(b, c, d, a, k[15], 22, 1236535329);
    a = gg(a, b, c, d, k[1], 5, -165796510); d = gg(d, a, b, c, k[6], 9, -1069501632);
    c = gg(c, d, a, b, k[11], 14, 643717713); b = gg(b, c, d, a, k[0], 20, -373897302);
    a = gg(a, b, c, d, k[5], 5, -701558691); d = gg(d, a, b, c, k[10], 9, 38016083);
    c = gg(c, d, a, b, k[15], 14, -660478335); b = gg(b, c, d, a, k[4], 20, -405537848);
    a = gg(a, b, c, d, k[9], 5, 568446438); d = gg(d, a, b, c, k[14], 9, -1019803690);
    c = gg(c, d, a, b, k[3], 14, -187363961); b = gg(b, c, d, a, k[8], 20, 1163531501);
    a = gg(a, b, c, d, k[13], 5, -1444681467); d = gg(d, a, b, c, k[2], 9, -51403784);
    c = gg(c, d, a, b, k[7], 14, 1735328473); b = gg(b, c, d, a, k[12], 20, -1926607734);
    a = hh(a, b, c, d, k[5], 4, -378558); d = hh(d, a, b, c, k[8], 11, -2022574463);
    c = hh(c, d, a, b, k[11], 16, 1839030562); b = hh(b, c, d, a, k[14], 23, -35309556);
    a = hh(a, b, c, d, k[1], 4, -1530992060); d = hh(d, a, b, c, k[4], 11, 1272893353);
    c = hh(c, d, a, b, k[7], 16, -155497632); b = hh(b, c, d, a, k[10], 23, -1094730640);
    a = hh(a, b, c, d, k[13], 4, 681279174); d = hh(d, a, b, c, k[0], 11, -358537222);
    c = hh(c, d, a, b, k[3], 16, -722521979); b = hh(b, c, d, a, k[6], 23, 76029189);
    a = hh(a, b, c, d, k[9], 4, -640364487); d = hh(d, a, b, c, k[12], 11, -421815835);
    c = hh(c, d, a, b, k[15], 16, 530742520); b = hh(b, c, d, a, k[2], 23, -995338651);
    a = ii(a, b, c, d, k[0], 6, -198630844); d = ii(d, a, b, c, k[7], 10, 1126891415);
    c = ii(c, d, a, b, k[14], 15, -1416354905); b = ii(b, c, d, a, k[5], 21, -57434055);
    a = ii(a, b, c, d, k[12], 6, 1700485571); d = ii(d, a, b, c, k[3], 10, -1894986606);
    c = ii(c, d, a, b, k[10], 15, -1051523); b = ii(b, c, d, a, k[1], 21, -2054922799);
    a = ii(a, b, c, d, k[8], 6, 1873313359); d = ii(d, a, b, c, k[15], 10, -30611744);
    c = ii(c, d, a, b, k[6], 15, -1560198380); b = ii(b, c, d, a, k[13], 21, 1309151649);
    a = ii(a, b, c, d, k[4], 6, -145523070); d = ii(d, a, b, c, k[11], 10, -1120210379);
    c = ii(c, d, a, b, k[2], 15, 718787259); b = ii(b, c, d, a, k[9], 21, -343485551);
    x[0] = add(a, x[0]); x[1] = add(b, x[1]); x[2] = add(c, x[2]); x[3] = add(d, x[3]);
  }
  function blk(s) {
    const md5blks = [];
    for (let i = 0; i < 64; i += 4) md5blks[i >> 2] = s.charCodeAt(i) + (s.charCodeAt(i + 1) << 8) + (s.charCodeAt(i + 2) << 16) + (s.charCodeAt(i + 3) << 24);
    return md5blks;
  }
  let byteStr = str;
  const n = byteStr.length;
  const state = [1732584193, -271733879, -1732584194, 271733878];
  let i;
  for (i = 64; i <= n; i += 64) cycle(state, blk(byteStr.substring(i - 64, i)));
  byteStr = byteStr.substring(i - 64);
  const tail = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (i = 0; i < byteStr.length; i++) tail[i >> 2] |= byteStr.charCodeAt(i) << ((i % 4) * 8);
  tail[i >> 2] |= 0x80 << ((i % 4) * 8);
  if (i > 55) { cycle(state, tail); for (i = 0; i < 16; i++) tail[i] = 0; }
  tail[14] = n * 8;
  cycle(state, tail);
  return state;
}function md5Hex(text) {
  const bytes = utf8Bytes(text);
  let byteStr = '';
  for (let i = 0; i < bytes.length; i++) byteStr += String.fromCharCode(bytes[i]);
  const s = md5(byteStr);
  let out = '';
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      const byte = (s[i] >> (j * 8)) & 255;
      out += (byte < 16 ? '0' : '') + byte.toString(16);
    }
  }
  return out;
}

function b64ToBytes(b64) {
  const table = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = String(b64 || '').replace(/[^A-Za-z0-9+/=]/g, '');
  const out = [];
  for (let i = 0; i + 3 < clean.length; i += 4) {
    const c0 = table.indexOf(clean.charAt(i));
    const c1 = table.indexOf(clean.charAt(i + 1));
    const c2 = table.indexOf(clean.charAt(i + 2));
    const c3 = table.indexOf(clean.charAt(i + 3));
    if (c0 < 0 || c1 < 0) break;
    out.push((c0 << 2) | (c1 >> 4));
    if (c2 >= 0) out.push(((c1 & 15) << 4) | (c2 >> 2));
    if (c3 >= 0) out.push(((c2 & 3) << 6) | c3);
  }
  return out;
}

function bytesToUtf8(bytes) {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i];
    if (b < 0x80) { out += String.fromCharCode(b); i += 1; }
    else if (b < 0xe0) { out += String.fromCharCode(((b & 31) << 6) | (bytes[i + 1] & 63)); i += 2; }
    else if (b < 0xf0) { out += String.fromCharCode(((b & 15) << 12) | ((bytes[i + 1] & 63) << 6) | (bytes[i + 2] & 63)); i += 3; }
    else {
      const cp = (((b & 7) << 18) | ((bytes[i + 1] & 63) << 12) | ((bytes[i + 2] & 63) << 6) | (bytes[i + 3] & 63)) - 65536;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 1023));
      i += 4;
    }
  }
  return out;
}

const AES_SBOX = [
  0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
  0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
  0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
  0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
  0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
  0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
  0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
  0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
  0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
  0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
  0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
  0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
  0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
  0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
  0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
  0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
];
const AES_INV_SBOX = [];
for (let i = 0; i < 256; i++) AES_INV_SBOX[AES_SBOX[i]] = i;
const AES_RCON = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36];

function gmul(a, b) {
  let p = 0;
  for (let i = 0; i < 8; i++) {
    if (b & 1) p ^= a;
    const hi = a & 0x80;
    a = (a << 1) & 0xff;
    if (hi) a ^= 0x1b;
    b >>= 1;
  }
  return p & 0xff;
}

function aesKeyExpansion(key) {
  const w = [];
  for (let i = 0; i < 4; i++) w.push([key[4 * i], key[4 * i + 1], key[4 * i + 2], key[4 * i + 3]]);
  for (let i = 4; i < 44; i++) {
    let t = w[i - 1].slice();
    if (i % 4 === 0) {
      t = [AES_SBOX[t[1]], AES_SBOX[t[2]], AES_SBOX[t[3]], AES_SBOX[t[0]]];
      t[0] ^= AES_RCON[i / 4 - 1];
    }
    w.push([w[i - 4][0] ^ t[0], w[i - 4][1] ^ t[1], w[i - 4][2] ^ t[2], w[i - 4][3] ^ t[3]]);
  }
  return w;
}

function aesAddRoundKey(s, w, round) { for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) s[r][c] ^= w[round * 4 + c][r]; }
function aesInvSubBytes(s) { for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) s[r][c] = AES_INV_SBOX[s[r][c]]; }
function aesInvShiftRows(s) { for (let r = 1; r < 4; r++) { const row = [s[r][0], s[r][1], s[r][2], s[r][3]]; for (let c = 0; c < 4; c++) s[r][(c + r) % 4] = row[c]; } }
function aesInvMixColumns(s) {
  for (let c = 0; c < 4; c++) {
    const a0 = s[0][c], a1 = s[1][c], a2 = s[2][c], a3 = s[3][c];
    s[0][c] = gmul(a0, 14) ^ gmul(a1, 11) ^ gmul(a2, 13) ^ gmul(a3, 9);
    s[1][c] = gmul(a0, 9) ^ gmul(a1, 14) ^ gmul(a2, 11) ^ gmul(a3, 13);
    s[2][c] = gmul(a0, 13) ^ gmul(a1, 9) ^ gmul(a2, 14) ^ gmul(a3, 11);
    s[3][c] = gmul(a0, 11) ^ gmul(a1, 13) ^ gmul(a2, 9) ^ gmul(a3, 14);
  }
}

function aesDecryptBlock(block, w) {
  const s = [[], [], [], []];
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) s[r][c] = block[r + 4 * c];
  aesAddRoundKey(s, w, 10);
  for (let round = 9; round >= 1; round--) {
    aesInvShiftRows(s);
    aesInvSubBytes(s);
    aesAddRoundKey(s, w, round);
    aesInvMixColumns(s);
  }
  aesInvShiftRows(s);
  aesInvSubBytes(s);
  aesAddRoundKey(s, w, 0);
  const out = [];
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) out[r + 4 * c] = s[r][c];
  return out;
}

function aesCbcDecrypt(cipherBytes, keyBytes, ivBytes) {
  const w = aesKeyExpansion(keyBytes);
  const out = [];
  let prev = ivBytes.slice();
  for (let off = 0; off + 16 <= cipherBytes.length; off += 16) {
    const block = cipherBytes.slice(off, off + 16);
    const dec = aesDecryptBlock(block, w);
    for (let i = 0; i < 16; i++) out.push(dec[i] ^ prev[i]);
    prev = block;
  }
  const pad = out.length ? out[out.length - 1] : 0;
  if (pad > 0 && pad <= 16 && pad <= out.length) return out.slice(0, out.length - pad);
  return out;
}

function md5Sign(params, signKey) {
  const keys = Object.keys(params).filter((k) => k !== 'sign').sort();
  let s = '';
  for (let i = 0; i < keys.length; i++) s += keys[i] + '=' + params[keys[i]];
  const full = s + signKey;
  return md5Hex(full);
}

function aesCbcDecryptB64(b64, keyStr) {
  try {
    const raw = b64ToBytes(b64);
    if (raw.length < 32 || raw.length % 16 !== 0) return '';
    const key = [];
    for (let i = 0; i < keyStr.length; i++) key.push(keyStr.charCodeAt(i) & 0xff);
    const bytes = aesCbcDecrypt(raw.slice(16), key, raw.slice(0, 16));
    return bytesToUtf8(bytes);
  } catch (e) {
    return '';
  }
}
/*
 * 猫源（App 端 cat 源 / QuickJS 契约）——由 /home/spider/py/世界听书[听].py 转换
 * 站点：275听书 app.365ting.com/listen/Apitzg2025/ （+ 拾音盘 api.365ting.com 备用）
 * 类型：有声书（[听]，m4a/mp4 音频直链）
 *
 * 契约要点：
 *  1) 六个路由全部返回 JSON 字符串，不是对象。
 *  2) 无 Web API：URL/MD5 纯 JS 实现；275 播放地址要 timeStamp+盐 双重 MD5 签名。
 *  3) ★ 猫源不能落盘 → py 版的落盘缓存（device_id/专辑映射）改成模块内存缓存。
 *  4) play 返回 format:'audio/mp4'（275 原生源是 m4a）；275 源用 okhttp UA，
 *     拾音盘 stream 用浏览器 UA（okhttp UA 会被 CDN 卡死）。
 *  5) 播放头只给 User-Agent，不给 Referer。
 */

const DEFAULT_BASE = 'https://app.365ting.com/listen/Apitzg2025/';
const CONFIG_URLS = ['http://101.43.48.231:8090/config/tingchina2025.txt'];
const API = 'https://api.365ting.com';
const TY = API + '/tingyou-app';
const SIGN_KEY = 'J9gSpfUlzYxE8Hn5IXiGaD2jVMrwAm0K';
const SEARCH_TOKEN = 'abcSEARCH-2025';

const UA = 'TingShiJie/1.8.8 (m.i275.com)';
const APP_UA = 'okhttp/4.9.3';
const BROWSER_UA = 'Mozilla/5.0 (Linux; Android 13; M2102K1C) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';

const TIMEOUT = 15000;
const PAGE_SIZE = 120;
const SRC_TTL = 300000;
const PLAY_FLAG = '拾音盘';
const NATIVE_FLAG = '275听书';

const CLASSES = [
  { type_id: '6', type_name: '玄幻奇幻' }, { type_id: '7', type_name: '都市言情' },
  { type_id: '8', type_name: '宫斗女频' }, { type_id: '9', type_name: '官场商战' },
  { type_id: '10', type_name: '武侠仙侠' }, { type_id: '11', type_name: '刑侦推理' },
  { type_id: '12', type_name: '探险科幻' }, { type_id: '13', type_name: '重生穿越' },
  { type_id: '14', type_name: '恐怖惊悚' }, { type_id: '15', type_name: '文学历史' },
  { type_id: '49', type_name: '两性情感' },
];

/* ========================== 内存缓存 ========================== */

let BASE = DEFAULT_BASE;
let DEVICE_ID = '';
let UID = '';
let ALBUM_MAP = {};
let PLAT_MAP = {};
let TY_META = {};
let INFO_CACHE = {};
let SRC_CACHE = {};
let BOOK_CACHE = {};
let CHAP_CACHE = {};
let TY_MISS = {};

/* ========================== 基础工具 ========================== */

function str(v) { return v === null || v === undefined ? '' : String(v); }
function num(v, fb) { const n = Number(v); return Number.isFinite(n) ? n : (fb || 0); }
function pageOf(v) { const n = num(v, 1); return n > 0 ? n : 1; }

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function randomHex(n) {
  let s = '';
  const chars = '0123456789abcdef';
  for (let i = 0; i < n; i++) s += chars.charAt(Math.floor(Math.random() * 16));
  return s;
}

function buildQuery(obj) {
  const keys = Object.keys(obj);
  const parts = [];
  for (let i = 0; i < keys.length; i++) parts.push(encodeURIComponent(keys[i]) + '=' + encodeURIComponent(str(obj[keys[i]])));
  return parts.join('&');
}

async function httpText(url, options, tries) {
  const t = tries || 2;
  for (let i = 0; i < t; i++) {
    try {
      const resp = await req(url, options);
      if (resp && typeof resp.content === 'string' && resp.content.length) return resp.content;
    } catch (e) {}
    if (i < t - 1) await sleep(500);
  }
  return '';
}

async function httpJson(method, url, headers, data, tries) {
  const options = { method: method || 'get', headers: headers || { 'User-Agent': APP_UA }, timeout: TIMEOUT };
  if (method === 'post') {
    options.data = data || {};
    options.postType = 'json';
    options.headers = Object.assign({ 'User-Agent': APP_UA, 'Content-Type': 'application/json' }, headers || {});
  }
  const raw = await httpText(url, options, tries || 2);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

/* ========================== 275 官方接口 ========================== */

async function api275(path, params, ua) {
  let url = BASE + path;
  if (params) url += '?' + buildQuery(params);
  const j = await httpJson('get', url, { 'User-Agent': ua || UA }, null, 2);
  if (!j || j.status !== 0) return null;
  return j.data || {};
}

function itemOf(x) {
  return {
    vod_id: '275_' + str(x.id),
    vod_name: str(x.bookTitle),
    vod_pic: str(x.bookImage),
    vod_remarks: str(x.bookAnchor),
  };
}

async function listByCat(tid, page, size) {
  const data = await api275('appHomeByCategory?categoryId=' + encodeURIComponent(tid) + '&page=' + num(page, 1) + '&size=' + num(size, PAGE_SIZE));
  const list = data && data.length ? data : [];
  const out = [];
  for (let i = 0; i < list.length; i++) out.push(itemOf(list[i]));
  return out;
}

async function bookData(bid) {
  if (BOOK_CACHE[bid]) return BOOK_CACHE[bid];
  const data = await api275('book?bookId=' + encodeURIComponent(bid));
  const b = (data && data.bookData) || {};
  if (b && Object.keys(b).length) {
    if (Object.keys(BOOK_CACHE).length > 32) BOOK_CACHE = {};
    BOOK_CACHE[bid] = b;
  }
  return b;
}

async function bookChapters(bid, maxPages) {
  if (CHAP_CACHE[bid]) return CHAP_CACHE[bid];
  const out = [];
  let page = 1;
  let total = 0;
  const limit = maxPages || 8;
  while (page <= limit) {
    const d = await api275('chapter?size=1000&page=' + page + '&sort=asc&bookId=' + encodeURIComponent(bid));
    const lst = (d && d.list) || [];
    for (let i = 0; i < lst.length; i++) out.push(lst[i]);
    total = num(d && d.count, 0);
    if (!lst.length || out.length >= total || lst.length < 1000) break;
    page++;
  }
  if (out.length) {
    if (Object.keys(CHAP_CACHE).length > 8) CHAP_CACHE = {};
    CHAP_CACHE[bid] = { list: out, total: total };
  }
  return { list: out, total: total };
}

/* ========================== 拾音盘（备用） ========================== */

async function tySearch(keyword) {
  const j = await httpJson('get', TY + '/search?keyword=' + encodeURIComponent(keyword), { 'User-Agent': BROWSER_UA }, null, 1);
  const items = (j && j.data && j.data.items) || [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it && it.id) TY_META[str(it.id)] = it;
  }
  return items;
}

async function getUid() {
  if (UID) return UID;
  if (!DEVICE_ID) DEVICE_ID = 'tvbox-tingshijie-' + randomHex(12) + Date.now().toString(16);
  const j = await httpJson('post', API + '/api/auth/device-login', null, { device_id: DEVICE_ID }, 2);
  const uid = j && j.data ? j.data.user_id : 0;
  if (!uid) return '';
  UID = str(uid);
  return UID;
}

async function doImport(uid, tyId) {
  for (let round = 0; round < 2; round++) {
    const j = await httpJson('post', TY + '/import', null, { user_id: uid, album_id: tyId }, 1);
    const task = j && j.data ? j.data.task_id : '';
    if (!task) { await sleep(800); continue; }
    for (let i = 0; i < 12; i++) {
      const st = await httpJson('get', TY + '/import/status?task_id=' + encodeURIComponent(task), { 'User-Agent': BROWSER_UA }, null, 1);
      const d = (st && st.data) || {};
      if (d.status === 'done' && d.album_id) return str(d.album_id);
      if (d.status === 'failed') break;
      await sleep(800);
    }
  }
  return '';
}

async function getTracks(plat, uid) {
  for (let i = 0; i < 3; i++) {
    const j = await httpJson('get', API + '/api/albums/' + encodeURIComponent(plat) + '/tracks?user_id=' + encodeURIComponent(uid), { 'User-Agent': BROWSER_UA }, null, 2);
    let tracks = (j && j.data) || [];
    if (!Array.isArray(tracks)) tracks = tracks.tracks || tracks.list || [];
    if (tracks.length) return tracks;
    await sleep(600);
  }
  return [];
}

async function ensureAlbum(tyId) {
  tyId = str(tyId);
  if (INFO_CACHE[tyId]) return INFO_CACHE[tyId];
  const uid = await getUid();
  if (!uid) throw new Error('device-login 失败');
  let plat = PLAT_MAP[tyId] || '';
  if (!plat) plat = await doImport(uid, tyId);
  if (!plat) throw new Error('拾音盘提取未完成');
  PLAT_MAP[tyId] = plat;
  const tracks = await getTracks(plat, uid);
  const cached = TY_META[tyId] || {};
  const info = {
    platform_id: plat, ty_id: tyId,
    title: str(cached.title), cover: str(cached.cover_url),
    desc: str(cached.description), teller: str(cached.teller),
    count: num(cached.count, 0), tracks: tracks,
  };
  if (tracks.length) INFO_CACHE[tyId] = info;
  return info;
}

async function tyMatch(title, teller) {
  const items = await tySearch(title || '');
  const t = str(title).replace(/\s+/g, '');
  if (!t || !items.length) return null;
  const ok = (it) => {
    const x = str(it.title).replace(/\s+/g, '');
    return !!x && (x.indexOf(t) === 0 || t.indexOf(x) === 0 || x.indexOf(t) >= 0);
  };
  for (let i = 0; i < items.length; i++) {
    if (ok(items[i]) && teller && str(items[i].teller).indexOf(teller) >= 0) return items[i];
  }
  for (let i = 0; i < items.length; i++) if (ok(items[i])) return items[i];
  return null;
}

/* ========================== 详情组装 ========================== */

async function bookNative(bid, book) {
  const ch = await bookChapters(bid);
  const list = ch.list || [];
  if (!list.length) return null;
  return {
    native: true, bid: bid, ty_id: '', platform_id: '',
    title: str(book.bookTitle), cover: str(book.bookImage),
    desc: str(book.bookDesc), teller: str(book.bookAnchor),
    count: num(ch.total, list.length), tracks: [], chapters: list,
  };
}

async function bookToAlbum(bid) {
  const book = await bookData(bid);
  let info = null;
  if (ALBUM_MAP[bid]) {
    try { info = await ensureAlbum(ALBUM_MAP[bid]); } catch (e) { info = null; }
  } else if (book.bookTitle && !TY_MISS[bid]) {
    const hit = await tyMatch(book.bookTitle, book.bookAnchor || '');
    if (hit && hit.id) {
      const tyId = str(hit.id);
      ALBUM_MAP[bid] = tyId;
      try { info = await ensureAlbum(tyId); } catch (e) { info = null; }
    } else {
      TY_MISS[bid] = 1;
    }
  }
  if (info && info.tracks && info.tracks.length) {
    info.title = str(book.bookTitle) || info.title;
    info.cover = str(book.bookImage) || info.cover;
    info.desc = str(book.bookDesc) || info.desc;
    info.teller = str(book.bookAnchor) || info.teller || '';
    return info;
  }
  if (book.bookTitle) {
    const native = await bookNative(bid, book);
    if (native) return native;
  }
  return info;
}

function buildVod(raw, info) {
  const eps = [];
  let flag = PLAY_FLAG;
  if (info.native) {
    const chapters = info.chapters || [];
    for (let i = 0; i < chapters.length; i++) {
      const ch = chapters[i] || {};
      const cid = str(ch.chapterId || ch.url);
      if (!cid) continue;
      const name = str(ch.title).replace(/[#$]/g, ' ').trim() || ('第' + (i + 1) + '集');
      eps.push(name + '$275|' + info.bid + '|' + cid);
    }
    if (!eps.length) return null;
    flag = NATIVE_FLAG;
  } else {
    const tracks = info.tracks || [];
    const tyId = info.ty_id;
    for (let i = 0; i < tracks.length; i++) {
      const t = tracks[i] || {};
      const idx = t.track_no || i + 1;
      const name = str(t.title).replace(/[#$]/g, ' ').trim() || ('第' + idx + '集');
      eps.push(name + '$' + tyId + '|' + idx);
    }
    if (!eps.length) {
      const count = num(info.count, 0);
      if (count <= 0) return null;
      for (let n = 1; n <= count; n++) eps.push('第' + n + '集$' + tyId + '|' + n);
    }
  }
  return {
    vod_id: raw,
    vod_name: str(info.title),
    vod_pic: str(info.cover),
    vod_remarks: str(info.teller),
    vod_content: str(info.desc),
    vod_play_from: flag,
    vod_play_url: eps.join('#'),
  };
}

/* ========================== 六个路由 ========================== */

function init(cfg) {
  return true;
}

async function resolveBase() {
  const probe = async (c) => {
    const j = await httpJson('get', c + 'appHomeByCategory?categoryId=6&page=1&size=1', { 'User-Agent': UA }, null, 1);
    return !!(j && j.status === 0);
  };
  if (await probe(DEFAULT_BASE)) { BASE = DEFAULT_BASE; return BASE; }
  for (let i = 0; i < CONFIG_URLS.length; i++) {
    const text = (await httpText(CONFIG_URLS[i], { method: 'GET', headers: { 'User-Agent': UA }, timeout: 4000 }, 1)).trim();
    if (!text || text.length > 200) continue;
    if (!/^https?:\/\/[^"'<>]+$/.test(text)) continue;
    const c = text.charAt(text.length - 1) === '/' ? text : text + '/';
    if (await probe(c)) { BASE = c; return BASE; }
  }
  BASE = DEFAULT_BASE;
  return BASE;
}

async function home(filter) {
  await resolveBase();
  // App 契约：home 不带推荐列表，推荐交给 homeVod（App 会用 homeVod 覆盖 home.list）
  return JSON.stringify({ class: CLASSES, filters: {} });
}

async function homeVod() {
  await resolveBase();
  const list = await listByCat('6', 1, 12);
  return JSON.stringify({ list: list });
}

async function category(tid, pg, filter, extend) {
  const page = pageOf(pg);
  await resolveBase();
  const list = await listByCat(str(tid), page, PAGE_SIZE);
  const pagecount = list.length >= PAGE_SIZE ? page + 1 : page;
  return JSON.stringify({
    list: list,
    page: page,
    pagecount: pagecount,
    limit: PAGE_SIZE,
    total: pagecount * PAGE_SIZE,
  });
}

async function detail(id) {
  let raw = id;
  if (Array.isArray(raw)) raw = raw.length ? raw[0] : '';
  raw = str(raw).trim();
  if (!raw) return JSON.stringify({ list: [] });
  await resolveBase();
  let vod = null;
  for (let attempt = 0; attempt < 2 && !vod; attempt++) {
    try {
      let info = null;
      if (raw.indexOf('ty_') === 0) {
        info = await ensureAlbum(raw.substring(3));
      } else {
        info = await bookToAlbum(raw.replace('275_', ''));
      }
      if (info) vod = buildVod(raw, info);
    } catch (e) {}
    if (!vod && attempt === 0) await sleep(600);
  }
  if (!vod) {
    return JSON.stringify({ list: [{ vod_id: raw, vod_name: '获取详情失败', vod_pic: '', vod_content: '275 接口无数据，稍后重试。', vod_play_from: '', vod_play_url: '' }] });
  }
  return JSON.stringify({ list: [vod] });
}

async function search(wd, quick, pg) {
  const keyword = str(wd).trim();
  if (!keyword) return JSON.stringify({ list: [], page: 1, pagecount: 1, limit: 20, total: 0 });
  await resolveBase();
  const seen = {};
  const list = [];
  // 拾音盘（当前站点 400，保留兼容）
  const ty = await tySearch(keyword);
  for (let i = 0; i < ty.length; i++) {
    const it = ty[i] || {};
    const name = str(it.title);
    const k = name.replace(/\s+/g, '');
    if (!k || seen[k]) continue;
    seen[k] = 1;
    list.push({
      vod_id: 'ty_' + str(it.id),
      vod_name: name,
      vod_pic: str(it.cover_url),
      vod_remarks: str(it.teller || it.author) + '·' + str(it.count || '?') + '集',
    });
  }
  // 275 官方搜索
  const data = await api275('appSearch?client=babala-android&search=' + encodeURIComponent(keyword) + '&app_token=' + encodeURIComponent(SEARCH_TOKEN));
  const books = (data && data.bookData) || [];
  for (let i = 0; i < books.length; i++) {
    const x = books[i] || {};
    const name = str(x.bookTitle);
    const k = name.replace(/\s+/g, '');
    if (!k || seen[k]) continue;
    seen[k] = 1;
    list.push(itemOf(x));
  }
  return JSON.stringify({ list: list, page: 1, pagecount: 1, limit: 20, total: list.length });
}

async function nativeSrc(bid, cid) {
  const key = bid + '|' + cid;
  const c = SRC_CACHE[key];
  if (c && Date.now() - c[1] < SRC_TTL) return c[0];
  for (let i = 0; i < 3; i++) {
    const paths = ['AppGetChapterUrl', 'AppGetChapterUrl2023'];
    for (let p = 0; p < paths.length; p++) {
      const ts = String(Date.now());
      const sign = md5Hex(md5Hex(ts + SIGN_KEY) + SIGN_KEY);
      const j = await httpJson('get', BASE + paths[p] + '?' + buildQuery({
        timeStamp: ts, uid: '', chapterId: cid, addItParapet: sign, bookId: bid,
      }), { 'User-Agent': APP_UA }, null, 2);
      if (j && j.src) {
        SRC_CACHE[key] = { url: str(j.src), at: Date.now() };
        if (Object.keys(SRC_CACHE).length > 64) SRC_CACHE = {};
        return str(j.src);
      }
    }
    await sleep(800 * (i + 1));
  }
  return '';
}

async function play(flag, id) {
  let raw = id;
  if (Array.isArray(raw)) raw = raw.length ? raw[0] : '';
  raw = str(raw).trim();
  if (!raw) return JSON.stringify({ parse: 0, url: '', header: { 'User-Agent': APP_UA }, msg: '缺少播放参数' });
  const parts = raw.split('|');
  if (parts.length === 3 && parts[0] === '275') {
    const url = await nativeSrc(parts[1], parts[2]);
    if (!url) return JSON.stringify({ parse: 0, url: '', header: { 'User-Agent': APP_UA }, msg: '播放地址获取失败，稍后重试' });
    return JSON.stringify({ parse: 0, url: url, header: { 'User-Agent': APP_UA }, format: 'audio/mp4' });
  }
  if (parts.length === 2 && /^\d+$/.test(parts[1])) {
    const url = API + '/tingyou/stream?album=' + encodeURIComponent(parts[0]) + '&idx=' + encodeURIComponent(parts[1]);
    return JSON.stringify({ parse: 0, url: url, header: { 'User-Agent': BROWSER_UA }, format: 'audio/mpeg' });
  }
  return JSON.stringify({ parse: 0, url: '', header: { 'User-Agent': APP_UA }, msg: '播放参数异常' });
}

/* --------------------------------- 导出 --------------------------------- */

export function __jsEvalReturn() {
  return { init, home, homeVod, category, detail, play, search };
}
