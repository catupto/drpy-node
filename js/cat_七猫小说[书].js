/*
 * 猫源（App 端 cat 源 / QuickJS 契约）——由 /home/spider/py/七猫小说[书].py 转换
 * 站点：七猫免费小说 (www.qimao.com) + 微推/追文档 (wtzw.com)
 * 类型：小说阅读（[书]），play() 返回 novel:// 协议
 *
 * 契约要点：
 *  1) 六个路由全部返回 JSON 字符串，不是对象。
 *  2) 引擎没有 URL/fetch/TextEncoder：URL 拼接用纯 JS，MD5/AES 纯 JS 实现。
 *  3) play 返回 novel://{title,content}，App 阅读器直接消费。
 *  4) 播放头只给 User-Agent，不给 Referer。
 */

const HOST = 'https://www.qimao.com';
const SEARCH_HOST = 'https://api-bc.wtzw.com';
const CHAPTER_HOST = 'https://api-ks.wtzw.com';

const IMEI_IP = '2937357107';
const SIGN_KEY = 'd3dGiJc651gSQ8w1';
const AES_KEY = '242ccb8230d709e1';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36';
const TIMEOUT = 20000;
const PAGE_SIZE = 15;

const API_HEADERS = {
  'User-Agent': UA,
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'zh-CN,zh;q=0.9',
};
let SIGN_HEADERS = {
  'app-version': '51110',
  platform: 'android',
  reg: '0',
  AUTHORIZATION: '',
  'application-id': 'com.****.reader',
  'net-env': '1',
  channel: 'unknown',
  'qm-params': '',
};
try {
  SIGN_HEADERS.sign = md5Sign(SIGN_HEADERS, SIGN_KEY);
} catch (e) {
  SIGN_HEADERS.sign = '';
}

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

/* ========================== 基础工具 ========================== */

function str(val) { return val === null || val === undefined ? '' : String(val); }
function num(val, fb) { const n = Number(val); return Number.isFinite(n) ? n : (fb || 0); }
function pageOf(v) { const n = num(v, 1); return n > 0 ? n : 1; }

async function httpGet(url, headers, tries) {
  const h = headers || API_HEADERS;
  const t = tries || 2;
  for (let i = 0; i < t; i++) {
    try {
      const resp = await req(url, { method: 'GET', headers: h, timeout: TIMEOUT });
      if (resp && typeof resp.content === 'string') return resp.content;
    } catch (e) {}
    if (i < t - 1) await new Promise(r => setTimeout(r, 500));
  }
  return '';
}

async function getJson(url, headers, tries) {
  const raw = await httpGet(url, headers, tries);
  if (!raw) return {};
  try { return JSON.parse(raw); } catch (e) { return {}; }
}

function buildQuery(obj) {
  const keys = Object.keys(obj).sort();
  const parts = [];
  for (let i = 0; i < keys.length; i++) parts.push(keys[i] + '=' + encodeURIComponent(str(obj[keys[i]])));
  return parts.join('&');
}

/* ========================== 类别/筛选定义 ========================== */

const CLASSES = [
  { type_id: 'a', type_name: '全部' },
  { type_id: '1', type_name: '女生原创' },
  { type_id: '0', type_name: '男生原创' },
  { type_id: '2', type_name: '出版图书' },
];

const CAT_OPT_A = [['全部','a'],['玄幻','1'],['奇幻','2'],['武侠','3'],['仙侠','4'],['都市','5'],['历史','6'],['军事','7'],['游戏','8'],['体育','9'],['科幻','10'],['悬疑','11'],['灵异','12'],['二次元','13'],['短篇','14'],['古言','15'],['现言','16'],['幻言','17'],['青春','18'],['纯爱','19'],['衍生','20'],['短篇','21'],['文学','22'],['社科','23'],['经管','24'],['生活','25'],['少儿','26'],['教材','27'],['考试','28'],['科技','29'],['艺术','30'],['医药','31'],['计算机','32']];
const CAT_OPT_1 = [['全部','a'],['古言','15'],['现言','16'],['幻言','17'],['青春','18'],['纯爱','19'],['衍生','20'],['短篇','21']];
const CAT_OPT_0 = [['全部','a'],['玄幻','1'],['奇幻','2'],['武侠','3'],['仙侠','4'],['都市','5'],['历史','6'],['军事','7'],['游戏','8'],['体育','9'],['科幻','10'],['悬疑','11'],['灵异','12'],['二次元','13'],['短篇','14']];
const CAT_OPT_2 = [['全部','a'],['文学','22'],['社科','23'],['经管','24'],['生活','25'],['少儿','26'],['教材','27'],['考试','28'],['科技','29'],['艺术','30'],['医药','31'],['计算机','32']];

const WORDS_OPT = [['全部','a'],['100万以上','1'],['50-100万','2'],['30-50万','3'],['10-30万','4'],['10万以下','5']];
const UPDATE_OPT = [['全部','a'],['最近更新','1'],['本周更新','2'],['本月更新','3'],['更早','4']];
const OVER_OPT = [['全部','a'],['完结','1'],['连载','2']];
const ORDER_OPT = [['点击榜','click'],['推荐榜','recommend'],['收藏榜','collect'],['字数榜','words'],['更新榜','update']];

function toFilterVal(arr) { return arr.map((p) => ({ n: p[0], v: p[1] })); }

function buildFilters(tid) {
  const catMap = { a: CAT_OPT_A, 1: CAT_OPT_1, 0: CAT_OPT_0, 2: CAT_OPT_2 };
  const cat = catMap[tid] || CAT_OPT_A;
  return [
    { key: 'category1', name: '作品分类', value: toFilterVal(cat) },
    { key: 'category2', name: '子分类', value: toFilterVal([['全部','a']]) },
    { key: 'words', name: '作品字数', value: toFilterVal(WORDS_OPT) },
    { key: 'update_time', name: '更新时间', value: toFilterVal(UPDATE_OPT) },
    { key: 'is_over', name: '是否完结', value: toFilterVal(OVER_OPT) },
    { key: 'order', name: '排序', value: toFilterVal(ORDER_OPT) },
  ];
}

/* ========================== 六个路由 ========================== */

function init(cfg) { return true; }

function home(filter) {
  const classes = CLASSES.slice();
  const filters = {};
  for (let i = 0; i < classes.length; i++) filters[classes[i].type_id] = buildFilters(classes[i].type_id);
  return JSON.stringify({ class: classes, filters: filters });
}

function homeVod() { return JSON.stringify({ list: [] }); }

async function category(tid, pg, filter, extend) {
  const page = pageOf(pg);
  const id = str(tid);
  const params = {
    channel: id,
    category1: 'a', category2: 'a', words: 'a', update_time: 'a', is_vip: 'a', is_over: 'a', order: 'click',
    page: String(page),
  };
  if (extend && typeof extend === 'object') {
    for (const k of ['category1','category2','words','update_time','is_over','order']) {
      if (extend[k] && extend[k] !== 'a') params[k] = str(extend[k]);
    }
  } else if (filter && filter !== 'a' && filter !== '1') {
    params.category1 = str(filter);
  }
  const url = HOST + '/qimaoapi/api/classify/book-list?' + buildQuery(params);
  const data = await getJson(url, API_HEADERS);
  const books = (data.data || {}).book_list || [];
  const list = books.map((b) => ({
    vod_id: str(b.book_id),
    vod_name: str(b.title),
    vod_pic: str(b.image_link),
    vod_remarks: str(b.author),
    vod_content: str(b.intro || '') + ' | ' + str(b.words_num || '') + ' | ' + str(b.is_over_txt || ''),
  }));
  const pd = (data.data || {}).page_data || {};
  const total = num(pd.count, list.length * 10);
  const ps = num(pd.page_size, PAGE_SIZE);
  return JSON.stringify({
    list: list,
    page: page,
    pagecount: Math.max(page, Math.ceil(total / ps)),
    limit: ps,
    total: total,
  });
}

async function detail(id) {
  let raw = id;
  if (Array.isArray(raw)) raw = raw.length ? raw[0] : '';
  raw = str(raw).trim();
  const m = raw.match(/(\d+)/);
  const bookId = m ? m[1] : raw;
  if (!bookId) return JSON.stringify({ list: [] });

  const html = await httpGet(HOST + '/shuku/' + bookId + '/', API_HEADERS, 2);
  let vodName = '', vodPic = '', vodContent = '', vodRemarks = '', vodActor = '';
  if (html) {
    let t = html.match(/<title>([^<]+)免费阅读/);
    if (t) vodName = t[1].trim();
    if (!vodName) { t = html.match(/class="crumb-item disabled"[^>]*>\s*([^<]+)/); if (t) vodName = t[1].trim(); }
    t = html.match(/class="wrap-pic"[^>]*>\s*<img[^>]*src="([^"]+)"/);
    if (t) vodPic = t[1];
    t = html.match(/<p class="intro"[^>]*>([\s\S]*?)<\/p>/);
    if (t) { vodContent = t[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(); }
    else {
      t = html.match(/<meta[^>]*name="description"[^>]*content="([^"]*)"/);
      if (t) vodContent = t[1].trim();
    }
    const tags = html.match(/class="crumb-item disabled"[^>]*>\s*([^<]+)/g) || [];
    const filtered = tags.map((x) => x.replace(/class="crumb-item disabled"[^>]*>\s*([^<]+)/, '$1')).filter((x) => x && !/^首页$/.test(x) && !/^\d+(\.\d+)?万?字?$/.test(x));
    if (filtered.length) { vodRemarks = filtered.join(' '); }
    t = html.match(/class="s-author"[^>]*><a[^>]*>([^<]+)<\/a>/);
    if (!t) t = html.match(/class="sub-title"[^>]*>.*?作者\s*[:：]\s*<em[^>]*><a[^>]*>([^<]+)<\/a>/);
    if (t) vodActor = t[1].trim();
  }

  const toc = await getJson(HOST + '/api/book/chapter-list?book_id=' + encodeURIComponent(bookId), API_HEADERS);
  const chapters = (toc.data || {}).chapters || [];
  const playUrl = chapters.map((ch) => {
    const title = str(ch.title).replace(/[|#$]/g, ' ');
    const chId = str(ch.id);
    return title + '$' + bookId + '@@' + chId + '@@' + title;
  }).join('#');

  const vod = {
    vod_id: bookId,
    vod_name: vodName || '未知书名',
    vod_pic: vodPic,
    vod_content: vodContent,
    vod_remarks: vodRemarks,
    vod_actor: vodActor,
    vod_director: vodActor,
    vod_play_from: '七猫小说',
    vod_play_url: playUrl,
  };
  return JSON.stringify({ list: [vod] });
}

async function search(wd, quick, pg) {
  const page = pageOf(pg);
  const keyword = str(wd).trim();
  if (!keyword) return JSON.stringify({ list: [], page: page, pagecount: 1, limit: PAGE_SIZE, total: 0 });
  const params = {
    extend: '', tab: '0', gender: '0', refresh_state: '8', page: String(page), wd: keyword,
    is_short_story_user: '0', imei_ip: IMEI_IP,
  };
  params.sign = md5Sign(params, SIGN_KEY);
  const query = buildQuery(params);
  const url = SEARCH_HOST + '/search/v1/words?' + query;
  const h = Object.assign({}, SIGN_HEADERS, { 'User-Agent': UA });
  const data = await getJson(url, h, 2);
  const books = (data.data || {}).books || [];
  const list = books.filter((b) => str(b.show_type) === '0').map((b) => ({
    vod_id: str(b.id),
    vod_name: str(b.original_title || b.title),
    vod_pic: str(b.image_link),
    vod_remarks: str(b.author),
    vod_content: str(b.intro),
  }));
  const meta = (data.data || {}).meta || {};
  const nextPage = num(meta.next_page, page + 1);
  return JSON.stringify({
    list: list,
    page: page,
    pagecount: nextPage > page ? nextPage : page,
    limit: PAGE_SIZE,
    total: nextPage > page ? 99999 : list.length,
  });
}

function playResult(url, title, content) {
  const payload = JSON.stringify({ title: title || '正文', content: content || '' });
  return JSON.stringify({ parse: 0, url: 'novel://' + payload, header: { 'User-Agent': UA } });
}

async function play(flag, id) {
  let raw = id;
  if (Array.isArray(raw)) raw = raw.length ? raw[0] : '';
  raw = str(raw).trim();
  if (!raw) return playResult('', '', '缺少播放地址');
  let rest = raw.indexOf('$') >= 0 ? raw.split('$', 2)[1] : raw;
  const parts = rest.split('@@');
  if (parts.length < 2) return playResult('', '', '参数格式错误');
  const bookId = parts[0];
  const chapterId = parts[1];

  const params = { id: bookId, chapterId: chapterId, imei_ip: IMEI_IP };
  params.sign = md5Sign(params, SIGN_KEY);
  const query = buildQuery(params);
  const url = CHAPTER_HOST + '/api/v1/chapter/content?' + query;
  const h = Object.assign({}, SIGN_HEADERS, { 'User-Agent': UA });
  const data = await getJson(url, h, 2);
  let content = '';
  if (data && data.data && data.data.content) {
    content = aesCbcDecryptB64(data.data.content, AES_KEY);
  }
  if (!content) content = '[解密失败]';
  const title = parts[2] || '第 ' + chapterId + ' 章';
  return playResult('', title, content);
}

/* --------------------------------- 导出 --------------------------------- */

export function __jsEvalReturn() {
  return { init, home, homeVod, category, detail, play, search };
}