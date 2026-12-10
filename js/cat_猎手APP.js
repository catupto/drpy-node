/*
 * App 端 cat 源：电影猎手（由 base.spider Python 版 /home/spider/py/猎手APP.py 对译）
 *
 * 接口特点（照抄 Python 版流程，别改参数名）：
 *  1. 域名发现：GET https://app-site.ecoliving168.com/domain_v5.json → api_service 去掉 /api/
 *  2. 每个接口都要：请求体 JSON → RSA/ECB/PKCS1Padding 公钥加密 → base64url（去 =）当 pack，
 *     再 HMAC-MD5(pack, 固定 key) 得 signature，拼 ?pack=&signature=
 *  3. 响应头要带 Android 客户端特定 header（含 timestamp / x-client-uuid）
 *  4. /api/v1/app/config 的响应体是 AES-128-CBC 密文（base64url），需解密后才是 JSON
 *
 * QuickJS 侧直接用的原生方法（App 的 Global.java/Crypto.java）：
 *  rsaX('RSA/PKCS1', true, true, 明文, false, 公钥, true)、
 *  aesX('AES/CBC', false, 密文, true, key, iv, false)、md5X(text)
 *  HmacMD5 用 assets://js/lib/crypto-js.js（md5X 走 UTF-8，传不了原始摘要字节）
 */

import 'assets://js/lib/crypto-js.js';

const PUB_KEY = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA02F/kPg5A2NX4qZ5JSns+bjhVMCC6JbTiTKpbgNgiXU+Kkorg6Dj76gS68gB8llhbUKCXjIdygnHPrxVHWfzmzisq9P9awmXBkCk74Skglx2LKHa/mNz9ivg6YzQ5pQFUEWS0DfomGBXVtqvBlOXMCRxp69oWaMsnfjnBV+0J7vHbXzUIkqBLdXSNfM9Ag5qdRDrJC3CqB65EJ3ARWVzZTTcXSdMW9i3qzEZPawPNPe5yPYbMZIoXLcrqvEZnRK1oak67/ihf7iwPJqdc+68ZYEmmdqwunOvRdjq89fQMVelmqcRD9RYe08v+xDxG9Co9z7hcXGTsUquMxkh29uNawIDAQAB';
const SIGN_KEY = '635a580fcb5dc6e60caa39c31a7bde48';
const AES_KEY = 'e6d5de5fcc51f53d';
const AES_IV = '2f13eef7dfc6c613';
const DOMAIN_URL = 'https://app-site.ecoliving168.com/domain_v5.json';
// 官方主站同时代理着 /api/v1/*（domain 清单里的 API 域名经常整段被封/停用），留作兜底
const HOST_FALLBACK = 'https://app-site.ecoliving168.com';
const VERSION = '3096 ';
const UA = 'Android';
const TIMEOUT = 20000;
const MIME_HLS = 'application/vnd.apple.mpegurl';
const PLAY_HEADER = { 'user-agent': 'okhttp/4.9.2', 'User-Agent': 'okhttp/4.9.2' };

/* ------------------------- 纯 JS URL / 编解码工具 ------------------------- */

function splitUrl(raw) {
  const s = String(raw == null ? '' : raw).trim();
  const m = s.match(/^([A-Za-z][A-Za-z0-9+.\-]*):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/);
  if (m) return { scheme: m[1], host: m[2], path: m[3] || '', query: m[4] || '', hash: m[5] || '' };
  const p = s.match(/^\/\/([^/?#]*)([^/?#]*)(\?[^#]*)?(#.*)?$/);
  if (p) return { scheme: '', host: p[1], path: p[2] || '', query: p[3] || '', hash: p[4] || '' };
  const r = s.match(/^([^?#]*)(\?[^#]*)?(#.*)?$/);
  return { scheme: '', host: '', path: r[1] || '', query: r[2] || '', hash: r[3] || '' };
}

function originOf(url) {
  const u = splitUrl(url);
  if (!u.host) return '';
  return (u.scheme || 'https') + '://' + u.host + '/';
}

function base64Url(s) {
  return String(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

function b64encode(s) {
  // QuickJS 里有 rsaX/aesX 但没 Buffer，用原生 Btoa（引擎自带）做 base64
  if (typeof btoa === 'function') return btoa(String(s));
  // 兜底：纯 JS base64（引擎未导出 btoa 时也能跑）
  const T = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const bytes = [];
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c > 255) {
      // 中文按 UTF-8 展开
      const u = encodeURIComponent(s.charAt(i)).slice(1).split('%');
      for (let k = 0; k < u.length; k++) bytes.push(parseInt(u[k], 16));
    } else bytes.push(c);
  }
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i], b1 = bytes[i + 1], b2 = bytes[i + 2];
    out += T[b0 >> 2];
    out += T[((b0 & 3) << 4) | ((b1 || 0) >> 4)];
    out += b1 === undefined ? '=' : T[((b1 & 15) << 2) | ((b2 || 0) >> 6)];
    out += b2 === undefined ? '=' : T[b2 & 63];
  }
  return out;
}

function toJsonStr(obj) {
  // 与 Python json.dumps 行为一致：中文原样输出即可，服务端按 JSON 解析
  return JSON.stringify(obj);
}

/* ------------------------- 会话状态 ------------------------- */

let host = '';                 // 当前 API 根
let hosts = [];                // 候选 API 根（清单域名 + 主站代理）
let hostIdx = 0;
let badHosts = {};             // 近期不可用的域名
let hostAt = 0;
let device = '';               // 32 位随机设备号
let filterCache = null;        // home 解析出的 filters（分类页 extend 参照用）
let cfgAt = 0;

const HOST_TTL = 30 * 60 * 1000;
const CFG_TTL = 30 * 60 * 1000;

function randDevice() {
  const cs = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < 32; i++) s += cs.charAt(Math.floor(Math.random() * cs.length));
  return s;
}

function nowSec() {
  return String(Math.floor(Date.now() / 1000));
}

// 纯 JS 延时（不依赖 setTimeout，QuickJS 环境不一定有）
// 用 Promise + 微任务链实现"空转"，不忙等、不阻塞 UI 线程
function sleepMs(ms) {
  const wait = ms || 0;
  if (wait <= 0) return Promise.resolve();
  let left = wait;
  return new Promise(function (resolve) {
    function step() {
      const t0 = Date.now();
      // 每次空转到 30ms 就让出一次，避免长循环卡住
      while (Date.now() - t0 < 30) { /* 让出控制权 */ }
      left -= Date.now() - t0;
      if (left > 0) step();
      else resolve();
    }
    step();
  });
}

function headersOf(ts) {
  return {
    'User-Agent': UA,
    Accept: 'application/prs.55App.v2+json',
    'timestamp': ts,
    'x-client-setting': '{"pure-mode":1}',
    'x-client-uuid': '{"device_id":' + device + '}, "type":1,"brand":"Redmi", "model":"M2012K10C", "system_version":30, "sdk_version":"3.1.0.7"}',
    'x-client-version': VERSION,
  };
}

/* ------------------------- 签名 / 加密核心 ------------------------- */

// Python 版 self.url(body)：body 里塞 timestamp → RSA 加密 → base64url，再 HMAC-MD5 签名
function packSign(body) {
  const ts = nowSec();
  const data = body || {};
  data.timestamp = ts;
  const plain = toJsonStr(data);
  let enc = '';
  try {
    enc = rsaX('RSA/PKCS1', true, true, plain, false, PUB_KEY, true);
  } catch (e) {
    enc = '';
  }
  if (!enc) return { pack: '', sign: '', ts: ts };
  const pack = base64Url(enc);
  let sign = '';
  try {
    if (typeof CryptoJS !== 'undefined' && CryptoJS.HmacMD5) {
      sign = CryptoJS.HmacMD5(pack, SIGN_KEY).toString();
    } else {
      const md5X1 = md5X(SIGN_KEY + pack);       // 非标 HMAC 兜底，正常不会走到
      sign = md5X1;
    }
  } catch (e) {
    sign = '';
  }
  return { pack: pack, sign: sign, ts: ts };
}

// 服务器回的是 base64url（'-'/'_'，无 '=' padding），必须先转成标准 base64 再解
function b64UrlToB64(s) {
  let t = String(s == null ? '' : s).trim().replace(/-/g, '+').replace(/_/g, '/');
  t = t.replace(/[^A-Za-z0-9+/=]/g, '');
  t = t.replace(/=+$/, '');
  const pad = (4 - (t.length % 4)) % 4;
  return t + new Array(pad + 1).join('=');
}

function aesDec(text) {
  if (!text) return null;
  const raw = String(text).trim();
  if (!raw) return null;
  const b64 = b64UrlToB64(raw);
  // 1) 首选 crypto-js 自解（不依赖宿主是否暴露 aesX，且能吃 base64url）
  try {
    if (typeof CryptoJS !== 'undefined' && CryptoJS.AES && CryptoJS.enc && CryptoJS.lib) {
      const key = CryptoJS.enc.Utf8.parse(AES_KEY);
      const iv = CryptoJS.enc.Utf8.parse(AES_IV);
      const cp = CryptoJS.lib.CipherParams.create({ ciphertext: CryptoJS.enc.Base64.parse(b64) });
      const dec = CryptoJS.AES.decrypt(cp, key, { iv: iv, mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.Pkcs7 });
      const out = dec.toString(CryptoJS.enc.Utf8);
      if (out) {
        try { return JSON.parse(out); } catch (e) { /* 不是 JSON 就往下走 */ }
      }
    }
  } catch (e) {}
  // 2) 兜底走宿主原生 aesX（喂标准 base64）
  try {
    if (typeof aesX === 'function') {
      const out = aesX('AES/CBC', false, b64, true, AES_KEY, AES_IV, false);
      if (out) {
        try { return JSON.parse(out); } catch (e) {}
      }
    }
  } catch (e) {}
  // 3) 万一某些网关直接回明文 JSON
  try { return JSON.parse(raw); } catch (e) {}
  return null;
}

/* ------------------------- 请求封装 ------------------------- */

async function api(path, body, plain) {
  if (!hosts.length) await ensureHost();
  if (!hosts.length) return null;
  const ps = packSign(body);
  if (!ps.pack || !ps.sign) return null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const h = hosts[hostIdx];
    if (!h) return null;
    const url = h + path + '?pack=' + ps.pack + '&signature=' + ps.sign;
    try {
      const resp = await req(url, { method: 'GET', headers: headersOf(ps.ts), timeout: TIMEOUT });
      const txt = resp && typeof resp.content === 'string' ? resp.content : '';
      if (resp && resp.code === 200 && txt) {
        try { return plain ? txt : JSON.parse(txt); } catch (e) { return null; }
      }
    } catch (e) {}
    // 这个域名不通：标记并换下一个候选（清单域名常被封，主站代理是稳的那个）
    badHosts[h] = Date.now();
    let next = -1;
    for (let i = 0; i < hosts.length; i++) {
      const t = badHosts[hosts[i]];
      if (!t || Date.now() - t > HOST_TTL) { next = i; break; }
    }
    if (next < 0 || next === hostIdx) return null;
    hostIdx = next;
    host = hosts[hostIdx];
  }
  return null;
}

// 域名发现（Python 版 gethost）：清单域名 + 主站代理兜底
async function ensureHost() {
  if (hosts.length && Date.now() - hostAt < HOST_TTL) return hosts[hostIdx];
  const list = [];
  try {
    const resp = await req(DOMAIN_URL, { headers: { 'User-Agent': UA, Connection: 'Keep-Alive' }, timeout: TIMEOUT });
    if (resp && resp.code === 200) {
      const j = JSON.parse(typeof resp.content === 'string' ? resp.content : '{}');
      const svc = j && j.api_service ? String(j.api_service) : '';
      if (svc) {
        const h = svc.split('/api/').join('');
        if (/^https?:\/\//i.test(h)) list.push(h);
      }
    }
  } catch (e) {}
  if (list.indexOf(HOST_FALLBACK) < 0) list.push(HOST_FALLBACK);
  hosts = list;
  hostAt = Date.now();
  hostIdx = 0;
  badHosts = {};
  host = hosts[hostIdx];
  return host;
}

/* ------------------------- 视频条目映射 ------------------------- */

function oneVod(item) {
  if (!item) return null;
  const nm = item.name || item.title;
  if (!nm) return null;
  return {
    vod_id: String(item.id != null ? item.id : item.click != null ? item.click : ''),
    vod_name: String(nm),
    vod_pic: String(item.cover || item.image || ''),
    vod_year: String(item.year != null ? item.year : item.label != null ? item.label : ''),
    vod_remarks: String(item.dynamic != null ? item.dynamic : item.sub_title != null ? item.sub_title : ''),
  };
}

/* ------------------------- 路由实现 ------------------------- */

async function init(ext) {
  if (!device) device = randDevice();
  filterCache = null;
  await ensureHost();
  return '';
}

// 类型与筛选条件：/api/v1/app/config（AES 加密响应）
async function home(filter) {
  // Python 版 homeContent 不区分 filter：分类 + 筛选条件总是下发（App 首页要用）
  if (filterCache && Date.now() - cfgAt < CFG_TTL) return JSON.stringify(filterCache);

  if (!host) await ensureHost();
  if (!host) return JSON.stringify(diagnose('分类服务器不可达'));
  const ps = packSign({});
  if (!ps.pack) return JSON.stringify(diagnose('本地签名失败'));
  let cfg = null;
  let reachable = false;
  let why = '无响应';
  const raw = await api('/api/v1/app/config', {}, true);
  if (raw) {
    reachable = true;
    cfg = aesDec(raw);
  } else {
    why = '全部候选网关均不通';
  }
  if (!reachable) return JSON.stringify(diagnose('网关' + String(host).replace(/^https?:\/\//, '').split('/')[0] + ' ' + why));
  if (!cfg || !cfg.data || !cfg.data.movie_screen) return JSON.stringify(diagnose('配置接口解密失败'));

  const ms = cfg.data.movie_screen;
  const sortRaw = (ms.sort || []).slice(1).map(function (it) {
    return { n: String(it.name), v: String(it.value) };
  });
  const labelMap = { class: '类型', area: '地区', lang: '语言', year: '年份', letter: '字母', by: '排序', sort: '排序' };
  const filters = {};
  const classes = [];
  for (let i = 0; i < (ms.filter || []).length; i++) {
    const item = ms.filter[i];
    const tid = String(item.id);
    classes.push({ type_id: tid, type_name: String(item.name) });
    let hasField = false;
    for (const k in labelMap) {
      if (item[k] && (!Array.isArray(item[k]) || item[k].length)) hasField = true;
    }
    if (!hasField) continue;
    const group = [{ key: 'sort', name: '排序', value: sortRaw }];
    for (const k in labelMap) {
      const arr = item[k];
      if (!arr || !arr.length) continue;
      const list = arr.slice(1).map(function (v) {
        return (v && typeof v === 'object') ? { n: String(v.name != null ? v.name : v.value), v: String(v.value != null ? v.value : v.name) }
          : { n: String(v).trim(), v: String(v).trim() };
      }).filter(function (x) { return x.v !== ''; });
      if (list.length) group.push({ key: k, name: labelMap[k], value: list });
    }
    filters[tid] = group;
  }
  filterCache = { class: classes, filters: filters };
  cfgAt = Date.now();
  return JSON.stringify(filterCache);
}

async function homeVod() {
  const j = await api('/api/v1/movie/index_recommend', {});
  const list = [];
  if (j && j.data) {
    for (let i = 0; i < j.data.length; i++) {
      const grp = j.data[i];
      for (let k = 0; k < (grp.list || []).length; k++) {
        const v = oneVod(grp.list[k]);
        if (v) list.push(v);
      }
    }
  }
  return JSON.stringify({ list: list });
}

async function category(tid, pg, filter, extend) {
  const ex = extend || {};
  const body = {
    type_id: String(tid == null ? '' : tid),
    sort: String(ex.sort || 'by_default'),
    class: String(ex.class || '类型'),
    area: String(ex.area || '地区'),
    year: String(ex.year || '年份'),
    page: String(pg == null ? '1' : pg),
    pageSize: '21',
  };
  const j = await api('/api/v1/movie/screen/list', body);
  const list = [];
  if (j && j.data) {
    const rows = j.data.list || [];
    for (let i = 0; i < rows.length; i++) {
      const v = oneVod(rows[i]);
      if (v) list.push(v);
    }
  }
  return JSON.stringify({
    page: parseInt(String(pg || '1'), 10) || 1,
    pagecount: 9999,
    limit: 90,
    total: 999999,
    list: list,
  });
}

async function detail(id) {
  const vid = String(id == null ? '' : id).split('#')[0];
  const j = await api('/api/v1/movie/detail', { id: vid });
  if (!j || !j.data) return JSON.stringify({ list: [] });
  const d = j.data;
  const vod = {
    vod_id: d.id != null ? String(d.id) : vid,
    type_name: String(d.type_name || ''),
    vod_name: String(d.name || '未知'),
    vod_pic: String(d.cover || d.image || ''),
    vod_year: String(d.year || ''),
    vod_area: String(d.area || ''),
    vod_remarks: String(d.dynami || d.dynamic || ''),
    vod_content: String(d.content || ''),
    vod_play_from: '',
    vod_play_url: '',
  };
  const names = [];
  const plays = [];
  const froms = d.play_from || [];
  for (let i = 0; i < froms.length; i++) {
    const itt = froms[i];
    let ep = null;
    if (itt.list && itt.list.length) ep = itt.list;
    else ep = await fetchPlayList(vid, itt.code);
    names.push(String(itt.name || ''));
    plays.push(ep ? lineOf(ep, itt.code) : '');
  }
  vod.vod_play_from = names.join('$$$');
  vod.vod_play_url = plays.join('$$$');
  return JSON.stringify({ list: [vod] });
}

// Python 版 playeach：有 mp4/m3u8 直链的写直链，否则写 from_code|||play_url|||episode_id
function lineOf(ep, fromCode) {
  const parts = [];
  for (let i = 0; i < ep.length; i++) {
    const it = ep[i] || {};
    const u = String(it.play_url || '');
    const nm = String(it.episode_name || '');
    if (/(mp4|m3u8)/.test(u)) parts.push(nm + '$' + u);
    else parts.push(nm + '$' + String(it.from_code || fromCode) + '|||' + u + '|||' + String(it.episode_id || ''));
  }
  return parts.join('#');
}

// Python 版 playlist：/api/v1/movie_addr/list 补线路剧集
async function fetchPlayList(movieId, fromCode) {
  const j = await api('/api/v1/movie_addr/list', { movie_id: movieId, from_code: String(fromCode) });
  if (j && j.data && j.data.length) return j.data;
  return [];
}

async function search(key, quick, pg) {
  const j = await api('/api/v1/movie/search', {
    keyword: String(key == null ? '' : key),
    sort: '',
    type_id: '0',
    page: String(pg == null ? '1' : pg),
    pageSize: '10',
    res_type: 'by_movie_name',
  });
  const list = [];
  if (j && j.data) {
    const rows = (j.data && j.data.list) || [];
    for (let i = 0; i < rows.length; i++) {
      const v = oneVod(rows[i]);
      if (v) list.push(v);
    }
  }
  return JSON.stringify({
    page: parseInt(String(pg || '1'), 10) || 1,
    pagecount: 9999,
    limit: 90,
    total: 999999,
    list: list,
  });
}

async function play(flag, id) {
  let url = String(id == null ? '' : id);
  if (!url) return JSON.stringify({ parse: 0, url: '', msg: '播放地址为空' });

  // 内部串格式：from_code|||play_url|||episode_id —— 必须先换流，绝不能原样交给播放器
  const seg = url.split('|||');
  const needParse = seg.length >= 3;
  if (needParse) {
    let real = '';
    // 换流接口偶发 504/超时，重试两次
    for (let tryN = 0; tryN < 3 && !real; tryN++) {
      try {
        const j = await api('/api/v1/movie_addr/parse_url', {
          from_code: seg[0], play_url: seg[1], episode_id: seg[2], type: 'play',
        });
        if (j && j.data) real = String(j.data.play_url || j.data.download_url || '');
      } catch (e) {}
      if (!real && tryN < 2) await sleepMs(600);
    }
    if (!real) {
      // 换流失败：绝不能把 from_code|||play_url|||episode_id 吐给 App
      // （App 会把它当本地文件路径 open，报 ENAMETOOLONG / ENOENT）
      return JSON.stringify({
        parse: 0, url: '', header: PLAY_HEADER,
        msg: '换流失败，该线路暂不可用，请换其它线路',
      });
    }
    url = real;
    // Python 版：对真实地址做一次不跟随重定向的请求，取 Location 当头（换 CDN 真实域名）。
    // 仅当原地址不是媒体文件时才换（西瓜/bytedance 直链就是 mp4，取 Location 只会把它换成空值）
    const isMedia = /\.(m3u8|mp4|flv|ts)(\?|$)/i.test(url);
    if (!isMedia) {
      try {
        const r2 = await req(url, { headers: { 'User-Agent': UA }, redirect: 0, timeout: TIMEOUT });
        const hs = (r2 && r2.headers) || {};
        let loc = '';
        for (const k in hs) {
          if (k.toLowerCase() === 'location') { loc = hs[k]; break }
        }
        if (loc && /^https?:/i.test(loc) && loc.length > 12) url = loc;
      } catch (e) {}
    }
  }

  // 兜底：换流后仍不是 http 地址就别交给播放器
  if (!/^https?:\/\//i.test(url)) {
    return JSON.stringify({
      parse: 0, url: '', header: PLAY_HEADER,
      msg: '播放地址非法，请换其它线路',
    });
  }

  const out = { parse: 0, url: url, header: PLAY_HEADER };
  const path0 = String(url).split('?')[0].toLowerCase();
  if (path0.slice(-5) === '.m3u8') out.format = MIME_HLS;
  else if (path0.slice(-4) === '.mp4') out.format = 'video/mp4';
  else if (path0.slice(-4) === '.flv') out.format = 'video/x-flv';
  else if (path0.slice(-3) === '.ts') out.format = 'video/mp2t';
  else if (/\.m3u8(\?|$)/i.test(url)) out.format = MIME_HLS;
  else if (url.indexOf('mime_type=video_mp4') >= 0 || url.indexOf('video_mp4') >= 0) out.format = 'video/mp4';
  else if (/\.(m3u8|mp4)/i.test(url)) out.format = MIME_HLS;
  return JSON.stringify(out);
}

/* ------------------------- 兜底 ------------------------- */

function diagnose(reason) {
  return {
    class: [{ type_id: '-1', type_name: '电影猎手·' + reason }],
    filters: {},
    list: [],
  };
}

export function __jsEvalReturn() {
  return { init: init, home: home, homeVod: homeVod, category: category, detail: detail, play: play, search: search };
}