/*
 * 骚火电影 (shdy3.com / shdy2.com / saohuo.vip) —— App 端 cat 源
 *
 * 契约：QuickJS 无 Web API；六个路由全部返回 JSON 字符串。
 * 网络：req 兼容（返回对象或 Promise 都支持）；多域名探测用 _http + complete 真并发。
 * 站点：saohuo 自定义模板，分类 /list/{id}.html，分页 /list/{id}-{pg}.html，
 *       详情 /movie/{id}.html，搜索 /s----------.html?wd=关键词，播放 /play/{id}-{线路}-{集}.html。
 * 播放：播放页 iframe -> hhjx.hhplayer.com -> POST /api/parse
 *       先 client_fallback:false；结果不是 youku 就直接用，否则 client_fallback:true 取真 m3u8。
 * 失败：请求失败给诊断卡，不把请求失败误当"无结果"；换流失败返回空 url + 明确 msg。
 * 版本自证：init 打印 + 首页/分类/搜索首条卡片角标 v1.0。
 *
 * 自检：
 *   node skills/cat-py-source-builder/scripts/appmode_harness.mjs 骚火电影_cat源_v1.0.js
 *   python3 skills/cat-py-source-builder/scripts/check_cat_json_contract.py --scan 骚火电影_cat源_v1.0.js
 */

const HOSTS = [
  'https://shdy3.com',
  'https://shdy2.com',
  'https://saohuo.vip',
];

// 首页抓不到时的分类兜底
const CLASS_FALLBACK = [
  { type_id: '1', type_name: '电影' },
  { type_id: '2', type_name: '电视剧' },
  { type_id: '4', type_name: '动漫' },
  { type_id: '22', type_name: '韩剧' },
  { type_id: '23', type_name: '美剧' },
];

const UA =
  'Mozilla/5.0 (Linux; Android 13; SM-S9080) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const TIMEOUT = 12000;                // 单次请求上限
const ROUND_BUDGET = 9000;            // 一轮多域名竞速的等待上限
const FAST_TIMEOUT = 8000;            // 单地址快速尝试上限
const HTML_TTL = 300000;               // 5 分钟 HTML 缓存
const MIME_HLS = 'application/vnd.apple.mpegurl';
const VERSION = 'v1.0';

let activeHost = HOSTS[0];             // 当前可用域名（粘性）
let hostHealth = {};                   // 每个域名最近一次健康结果
const pageCache = {};                  // path -> {t, html}
let classCache = [];                   // 首页/分类页解析出的分类表

/* ------------------------- 纯 JS URL 工具（无 URL 全局） ------------------------- */

function splitUrl(raw) {
  const s = String(raw == null ? '' : raw).trim();
  const m = s.match(/^([A-Za-z][A-Za-z0-9+.\-]*):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/);
  if (m) return { scheme: m[1], host: m[2], path: m[3] || '', query: m[4] || '', hash: m[5] || '' };
  const p = s.match(/^\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/);
  if (p) return { scheme: '', host: p[1], path: p[2] || '', query: p[3] || '', hash: p[4] || '' };
  const r = s.match(/^([^?#]*)(\?[^#]*)?(#.*)?$/);
  return { scheme: '', host: '', path: r[1] || '', query: r[2] || '', hash: r[3] || '' };
}

function normalizePath(path) {
  const p = String(path || '');
  const absolute = p.charAt(0) === '/';
  const trailing = p.length > 1 && p.charAt(p.length - 1) === '/';
  const parts = p.split('/');
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i];
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (out.length) out.pop();
      continue;
    }
    out.push(seg);
  }
  let res = out.join('/');
  if (absolute) res = '/' + res;
  if (trailing && res.charAt(res.length - 1) !== '/') res += '/';
  return res || (absolute ? '/' : '');
}

function resolveUrl(base, rel) {
  const s = String(rel == null ? '' : rel).trim();
  if (!s) return String(base || '');
  if (/^data:/i.test(s)) return '';
  const r = splitUrl(s);
  if (r.scheme) return s;
  const b = splitUrl(base);
  const scheme = b.scheme || 'https';
  const host = r.host || b.host;
  if (!host) return s;
  let path = r.path || '';
  if (!r.host) {
    if (path === '' && (r.query || r.hash)) {
      path = b.path || '/';
    } else {
      if (path.charAt(0) !== '/') {
        const bp = b.path || '/';
        const cut = bp.lastIndexOf('/');
        path = (cut >= 0 ? bp.slice(0, cut + 1) : '/') + path;
      }
      path = normalizePath(path);
    }
  }
  return scheme + '://' + host + path + (r.query || '') + (r.hash || '');
}

function originOf(url) {
  const u = splitUrl(url);
  if (!u.host) return activeHost + '/';
  return (u.scheme || 'https') + '://' + u.host + '/';
}

function pathWithQuery(url) {
  const u = splitUrl(url);
  if (!u.host) return String(url || '');
  return u.path + (u.query || '');
}

/* ------------------------------- HTTP 层 ------------------------------- */

function normalizeResponse(res) {
  if (!res || typeof res !== 'object') return { code: 0, content: '', headers: {} };
  const code = parseInt(res.code, 10) || 0;
  const content = typeof res.content === 'string' ? res.content : '';
  const headers = res.headers && typeof res.headers === 'object' ? res.headers : {};
  return { code: code, content: content, headers: headers };
}

// 兼容两种宿主：req 返回对象（同步）或 Promise（异步）
async function httpRequest(url, options) {
  try {
    const r = await req(url, options || {});
    return normalizeResponse(r);
  } catch (e) {
    return { code: 0, content: '', headers: {} };
  }
}

// 真并发：App 用 _http(url,{complete})；旧宿主/测试台回退 req
function httpAsync(url, options) {
  const opt = options || {};
  const ms = opt.timeout || TIMEOUT;
  return new Promise(function (resolve) {
    let done = false;
    const finish = function (res) {
      if (done) return;
      done = true;
      resolve(normalizeResponse(res));
    };
    try {
      if (typeof _http === 'function') {
        let timer = null;
        try {
          if (typeof setTimeout === 'function') {
            timer = setTimeout(function () { finish({ code: 0, content: '', headers: {} }); }, ms + 1500);
          }
        } catch (e) { timer = null; }
        const opts = {};
        for (const key in opt) {
          if (Object.prototype.hasOwnProperty.call(opt, key) && key !== 'complete') opts[key] = opt[key];
        }
        opts.complete = function (res) {
          try { if (timer !== null && typeof clearTimeout === 'function') clearTimeout(timer); } catch (e) { }
          finish(res);
        };
        _http(url, opts);
        return;
      }
    } catch (e) { /* 回退到 req */ }
    let r = null;
    try { r = req(url, opt); } catch (e) { finish(null); return; }
    if (r && typeof r.then === 'function') {
      r.then(function (res) { finish(res); }, function () { finish(null); });
    } else {
      finish(r);
    }
  });
}

/* ------------------------------- 基础工具 ------------------------------- */

function stripTags(html) {
  return String(html == null ? '' : html)
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function pageOf(value) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

function sleep(ms) {
  return new Promise(function (resolve) {
    try {
      if (typeof setTimeout === 'function') setTimeout(resolve, ms);
      else resolve();
    } catch (e) { resolve(); }
  });
}

function siteHeaders(url) {
  return {
    'User-Agent': UA,
    Referer: originOf(url),
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9',
  };
}

function videoHeader() {
  // 仅给 UA，避免 Referer 触发 CDN 盗链 403
  return { 'User-Agent': UA };
}

function guessFormat(url) {
  const s = String(url || '').toLowerCase();
  const p = s.split('?')[0];
  if (p.indexOf('.m3u8') >= 0 || p.indexOf('/m3u8') >= 0 || s.indexOf('.m3u8') >= 0) return MIME_HLS;
  if (p.indexOf('.mpd') >= 0) return 'application/dash+xml';
  if (p.indexOf('.mp4') >= 0) return 'video/mp4';
  if (p.indexOf('flv') >= 0 || s.indexOf('hls') >= 0) return MIME_HLS;
  return '';
}

function markVersion(list) {
  if (Array.isArray(list) && list.length) {
    const first = list[0];
    const remark = String(first.vod_remarks || '');
    if (remark.indexOf(VERSION) < 0) first.vod_remarks = (remark + ' ' + VERSION).trim();
  }
}

// Cloudflare 522 等错误页识别（不是有效内容）
function isCfError(html) {
  const s = String(html || '');
  if (!s) return true;
  if (s.indexOf('conexaomobileroleplay.eu.org | 522') >= 0) return true;
  if (/error code:\s*522/i.test(s)) return true;
  if (/522\s*connection timed out/i.test(s)) return true;
  if (s.length < 800 && /(^|\D)522(\D|$)/.test(s)) return true;
  return false;
}

function diagVod(reason) {
  return {
    vod_id: '/movie/0/0.html',
    vod_name: '骚火电影：暂时取不到数据',
    vod_pic: '',
    vod_remarks: '点开查看',
    vod_content: String(reason || '站点暂时不可用，请稍后重试或更换域名。'),
    vod_play_from: '提示',
    vod_play_url: '',
  };
}

function diagList(reason) {
  return [diagVod(reason)];
}

/* ---------------------------- 多域名并发探测 ---------------------------- */

function hostOrder() {
  const list = [];
  if (activeHost && HOSTS.indexOf(activeHost) >= 0) list.push(activeHost);
  for (let i = 0; i < HOSTS.length; i++) {
    if (HOSTS[i] !== activeHost) list.push(HOSTS[i]);
  }
  return list;
}

function targetOf(pathOrUrl, host) {
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  return host + (pathOrUrl.charAt(0) === '/' ? pathOrUrl : '/' + pathOrUrl);
}

// 真并发竞速：所有地址同时发请求，第一个有效响应即采用；失败的地址记录健康状态
async function raceRound(pathOrUrl) {
  const order = hostOrder();
  const targets = order.map(function (host) { return targetOf(pathOrUrl, host); });
  return await new Promise(function (resolve) {
    let pending = targets.length;
    let settled = false;
    let timer = null;
    const finish = function (html) {
      if (settled) return;
      settled = true;
      try { if (timer !== null && typeof clearTimeout === 'function') clearTimeout(timer); } catch (e) { }
      resolve(html);
    };
    try {
      if (typeof setTimeout === 'function') {
        timer = setTimeout(function () { finish(''); }, ROUND_BUDGET);
      }
    } catch (e) { timer = null; }
    targets.forEach(function (target, idx) {
      httpAsync(target, {
        method: 'GET',
        headers: siteHeaders(target),
        timeout: TIMEOUT,
      }).then(function (r) {
        const ok = r.code === 200 && r.content && !isCfError(r.content);
        if (ok) {
          hostHealth[order[idx]] = { ok: true, ts: Date.now() };
          if (!settled) activeHost = order[idx];
          finish(r.content);
          return;
        }
        hostHealth[order[idx]] = { ok: false, ts: Date.now() };
        pending--;
        if (pending <= 0) finish('');
      });
    });
  });
}

// 多域名探测：失败后再快速来一轮（典型 522 是秒回，二次探测代价小）
async function raceHosts(pathOrUrl) {
  const started = Date.now();
  let html = await raceRound(pathOrUrl);
  if (!html && (Date.now() - started) < 5000) {
    await sleep(800);
    html = await raceRound(pathOrUrl);
  }
  if (!html) {
    for (let i = 0; i < HOSTS.length; i++) hostHealth[HOSTS[i]] = { ok: false, ts: Date.now() };
  }
  return html;
}

// 单次尝试（固定地址，不竞速）
async function fetchOnce(pathOrUrl, host) {
  const target = targetOf(pathOrUrl, host);
  const r = await httpAsync(target, {
    method: 'GET',
    headers: siteHeaders(target),
    timeout: TIMEOUT,
  });
  if (r.code !== 200 || !r.content) return '';
  if (isCfError(r.content)) return '';
  return r.content;
}

// 快速单地址尝试：只打当前 activeHost，不竞速、不重试（兜底索引用，避免请求风暴）
async function fetchFast(pathOrUrl) {
  try {
    const target = targetOf(pathOrUrl, activeHost);
    const r = await httpAsync(target, {
      method: 'GET',
      headers: siteHeaders(target),
      timeout: FAST_TIMEOUT,
    });
    if (r.code !== 200 || !r.content) return '';
    if (isCfError(r.content)) return '';
    return r.content;
  } catch (e) {
    return '';
  }
}

/* -------------------------------- HTML 缓存 -------------------------------- */

async function getPage(pathOrUrl) {
  const key = String(pathOrUrl || '');
  if (!key) return '';
  const hit = pageCache[key];
  if (hit && Date.now() - hit.t < HTML_TTL) return hit.html;
  let html = '';
  try {
    html = await fetchOnce(key, activeHost);   // 先用粘性地址
  } catch (e) { html = ''; }
  if (!html) {
    try { html = await raceHosts(key); } catch (e) { html = ''; }
  }
  if (html) pageCache[key] = { t: Date.now(), html: html };
  return html;
}

/* -------------------------------- 解析层 -------------------------------- */

// 列表卡片（首页 / 分类 / 搜索）
function parseVods(html) {
  const list = [];
  const seen = {};
  if (!html) return list;
  const liRe = /<li[\s\S]*?<\/li>/g;
  let li;
  while ((li = liRe.exec(html)) !== null) {
    const block = li[0];
    const aMatch = block.match(/<a[^>]*href=["'](\/movie\/(\d+)\.html)["']([^>]*)>([\s\S]*?)<\/a>/);
    if (!aMatch) continue;
    const href = aMatch[1];
    const id = aMatch[2] || href;
    let title = '';
    const titleAttr = aMatch[3].match(/title=["']([^"']*)["']/);
    if (titleAttr) title = stripTags(titleAttr[1]);
    if (!title) {
      const altAttr = aMatch[4].match(/alt=["']([^"']*)["']/);
      if (altAttr) title = stripTags(altAttr[1]);
    }
    if (!title) {
      const pTitle = block.match(/<p class=["']v_title["'][^>]*>[\s\S]*?<\/p>/);
      if (pTitle) title = stripTags(pTitle[0]);
    }
    if (!title) continue;
    if (seen[id]) continue;
    seen[id] = true;
    let cover = '';
    const imgMatch = block.match(/data-original=["']([^"']+)["']/) || block.match(/src=["']([^"']+)["']/);
    if (imgMatch) cover = resolveUrl(activeHost + '/', imgMatch[1]);
    let remark = '';
    const noteMatch = block.match(/<div class=["']v_note["'][^>]*>([\s\S]*?)<\/div>/);
    if (noteMatch) remark = stripTags(noteMatch[1]);
    list.push({
      vod_id: href,
      vod_name: title,
      vod_pic: cover,
      vod_remarks: remark,
    });
  }
  return list;
}

// 分类导航（首页 / 分类页）
function parseClasses(html, skipNames) {
  const out = [];
  const seen = {};
  if (!html) return out;
  const re = /<a[^>]*href=["']\/list\/(\d+)\.html["'][^>]*>([\s\S]*?)<\/a>/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const name = stripTags(m[2]);
    if (!name || seen[m[1]] || name.length > 10) continue;
    if (skipNames && skipNames.indexOf(name) >= 0) continue;   // 过滤"全部"之类的入口
    seen[m[1]] = true;
    out.push({ type_id: m[1], type_name: name });
  }
  return out;
}

function mergeClasses() {
  const merged = [];
  const seen = {};
  const pool = classCache.concat(CLASS_FALLBACK);
  for (let i = 0; i < pool.length; i++) {
    const c = pool[i];
    if (!c || !c.type_id || seen[c.type_id]) continue;
    seen[c.type_id] = true;
    merged.push({ type_id: String(c.type_id), type_name: String(c.type_name || c.type_id) });
  }
  return merged;
}

// tid 兼容：type_id / 中文分类名 / 序号
function resolveTypeId(tid) {
  const s = String(tid == null ? '' : tid).trim();
  if (!s) return '1';
  const pool = mergeClasses();
  for (let i = 0; i < pool.length; i++) if (pool[i].type_id === s) return pool[i].type_id;
  const norm = s.replace(/[\s　]/g, '');
  for (let i = 0; i < pool.length; i++) {
    if (String(pool[i].type_name).replace(/[\s　]/g, '') === norm) return pool[i].type_id;
  }
  if (/^\d+$/.test(s)) return s;
  return '1';
}

// 详情页解析
function parseDetail(html) {
  const vod = {
    vod_id: '', vod_name: '', vod_pic: '', vod_remarks: '',
    vod_year: '', vod_actor: '', vod_content: '',
  };
  if (!html) return vod;
  const t = html.match(/<h1 class=["']v_title["'][^>]*>\s*<a[^>]*>([\s\S]*?)<\/a>/);
  if (t) vod.vod_name = stripTags(t[1]);
  const bg = html.match(/background-image:\s*url\((['"]?)([^'")]+)\1\)/i);
  if (bg) vod.vod_pic = resolveUrl(activeHost + '/', bg[2]);
  // 基础信息：大陆 / 2026 / 犯罪 / 导演:xxx / 主演:xxx
  let info = '';
  const infoM = html.match(/<p>\s*([^<]{2,400}?)\s*<a[^>]*class=["']go_more["']/);
  if (infoM) info = stripTags(infoM[1]);
  if (!info) {
    const fallback = html.match(/<p>([\s\S]{0,400}?)<a/);
    if (fallback) info = stripTags(fallback[1]);
  }
  if (info) {
    const parts = info.split('/');
    const head = [];
    for (let i = 0; i < parts.length && i < 3; i++) {
      const p = stripTags(parts[i]);
      if (p) head.push(p);
    }
    vod.vod_remarks = head.join(' / ');
    const yearM = info.match(/(19\d{2}|20\d{2})/);
    if (yearM) vod.vod_year = yearM[1];
    const actorM = info.match(/主演[:：]\s*([^/]+)/);
    if (actorM) vod.vod_actor = stripTags(actorM[1]);
  }
  const d = html.match(/<p class=["'][^"']*p_txt[^"']*["'][^>]*>([\s\S]{0,8000}?)<\/p>/);
  if (d) vod.vod_content = stripTags(d[1]);
  return vod;
}

// 线路与剧集（从详情页），剧集 id 存站内相对路径
function parseLines(html) {
  const froms = [];
  const lines = [];
  if (!html) return { from: '默认', url: '' };
  const fromBlock = html.match(/<ul class=["']from_list["'][^>]*>([\s\S]*?)<\/ul>/);
  if (fromBlock) {
    const liRe = /<li[\s\S]*?<\/li>/g;
    let li;
    while ((li = liRe.exec(fromBlock[1])) !== null) {
      const text = stripTags(li[0]);
      if (text) froms.push(text);
    }
  }
  const playBlock = html.match(/<ul[^>]*id=["']play_link["'][^>]*>([\s\S]*?)<\/ul>/);
  if (playBlock) {
    const liRe = /<li[\s\S]*?<\/li>/g;
    let li;
    while ((li = liRe.exec(playBlock[1])) !== null) {
      const block = li[0];
      const eps = [];
      const aRe = /<a[^>]*href=["']([^"']*\/play\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/g;
      let a;
      while ((a = aRe.exec(block)) !== null) {
        const href = a[1].trim();
        const label = stripTags(a[2]) || '正片';
        let epId = href;
        if (/^https?:\/\//i.test(href)) epId = pathWithQuery(href);
        else if (href.charAt(0) !== '/') epId = pathWithQuery(resolveUrl(activeHost + '/', href));
        eps.push({ href: epId, label: label, raw: label });
      }
      if (eps.length) {
        // 页面里是倒序（12、11…1），按数字升序重排
        eps.sort(function (x, y) {
          const nx = parseInt(String(x.raw).match(/\d+/) ? String(x.raw).match(/\d+/)[0] : '0', 10) || 0;
          const ny = parseInt(String(y.raw).match(/\d+/) ? String(y.raw).match(/\d+/)[0] : '0', 10) || 0;
          return nx - ny;
        });
        lines.push(eps.map(function (e, k) {
          const label = String(k + 1);
          return label + '$' + e.href;
        }).join('#'));
      }
    }
  }
  if (!lines.length) return { from: froms.length ? froms.join('$$$') : '默认', url: '' };
  const names = [];
  for (let i = 0; i < lines.length; i++) names.push(froms[i] || ('线路' + (i + 1)));
  return { from: names.join('$$$'), url: lines.join('$$$') };
}

// 旧版 player_data 变量（备用）
function parsePlayerData(html) {
  const at = html.indexOf('var player_data');
  if (at < 0) return null;
  const start = html.indexOf('{', at);
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let escaped = false;
  for (let i = start; i < html.length; i++) {
    const c = html.charAt(i);
    if (inStr) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(start, i + 1).replace(/\\\//g, '/'));
        } catch (e) {
          return null;
        }
      }
    }
  }
  return null;
}

/* -------------------------------- 六个路由 -------------------------------- */

function init(context, extend) {
  try {
    const ext = extend || context || {};
    if (ext && (ext.skey || ext.key)) {
      for (const k in pageCache) {
        if (Object.prototype.hasOwnProperty.call(pageCache, k)) delete pageCache[k];
      }
    }
  } catch (e) { }
  console.log('[骚火电影] ' + VERSION + ' init');
  return true;
}

async function home() {
  try {
    const html = await getPage('/');
    let classes = parseClasses(html);
    classCache = classes.slice();
    // 首页只有"电影/电视剧"，再从分类页补小类
    if (classes.length < 3) {
      const extraPaths = ['/list/1.html', '/list/2.html'];
      for (let i = 0; i < extraPaths.length; i++) {
        const sub = await getPage(extraPaths[i]);
        if (!sub) continue;
        const subs = parseClasses(sub, ['全部']);
        for (let k = 0; k < subs.length; k++) classCache.push(subs[k]);
      }
      classes = mergeClasses();
    }
    if (!classes.length) classes = CLASS_FALLBACK;
    return JSON.stringify({ class: classes, filters: {} });
  } catch (e) {
    return JSON.stringify({ class: CLASS_FALLBACK, filters: {} });
  }
}

async function homeVod() {
  return JSON.stringify({ list: [] });
}

async function category(tid, pg) {
  const page = pageOf(pg);
  const id = resolveTypeId(tid);
  try {
    const path = page <= 1 ? ('/list/' + id + '.html') : ('/list/' + id + '-' + page + '.html');
    const html = await getPage(path);
    if (!html) {
      return JSON.stringify({
        page: page, pagecount: 1, limit: 0, total: 0,
        list: diagList('分类页请求失败：' + id + ' 第 ' + page + ' 页。站点主域名当前 522/超时，属上游抖动，可稍后重试。'),
      });
    }
    let items = parseVods(html);
    // 页码：<span>1/10</span>
    let pageCount = 1;
    const pcMatch = html.match(/<span>\s*(\d+)\s*\/\s*(\d+)\s*<\/span>/);
    if (pcMatch) pageCount = Math.max(1, parseInt(pcMatch[2], 10) || 1);
    if (!items.length && page > 1) {
      // 兜底：用第 1 页本地切片
      const first = await getPage('/list/' + id + '.html');
      const all = parseVods(first);
      items = all.slice((page - 1) * 30, page * 30);
      if (all.length) pageCount = Math.max(pageCount, Math.ceil(all.length / 30));
    }
    const limit = items.length || 30;
    const list = page <= pageCount ? items : [];
    markVersion(list);
    return JSON.stringify({
      page: page,
      pagecount: Math.max(pageCount, page),
      limit: limit,
      total: pageCount * limit,
      list: list,
    });
  } catch (e) {
    return JSON.stringify({
      page: page, pagecount: 1, limit: 0, total: 0,
      list: diagList('分类解析异常：' + String(e && e.message ? e.message : e)),
    });
  }
}

async function detail(id) {
  try {
    let raw = id;
    if (Array.isArray(raw)) raw = raw.length ? raw[0] : '';
    raw = String(raw == null ? '' : raw).trim();
    if (!raw) return JSON.stringify({ list: [diagVod('缺少影片 id')] });
    let path;
    if (/^https?:\/\//i.test(raw)) path = pathWithQuery(raw);
    else {
      const idM = raw.match(/(\d+)/);
      path = '/movie/' + (idM ? idM[1] : raw.replace(/[^\w-]/g, '')) + '.html';
    }
    const html = await getPage(path);
    if (!html) return JSON.stringify({ list: [diagVod('详情页请求失败：' + path + '，站点暂时不可用。')] });
    const vod = parseDetail(html);
    const lines = parseLines(html);
    const idM = path.match(/\/movie\/(\d+)\.html/);
    vod.vod_id = idM ? ('/movie/' + idM[1] + '.html') : raw;
    if (!vod.vod_name) vod.vod_name = '未知影片';
    vod.vod_play_from = lines.from;
    vod.vod_play_url = lines.url;
    return JSON.stringify({ list: [vod] });
  } catch (e) {
    return JSON.stringify({ list: [diagVod('详情解析异常：' + String(e && e.message ? e.message : e))] });
  }
}

// 解析 bootstrap JSON（player 页面里的 window.__HHJX_BOOTSTRAP__）
function parseBootstrap(html) {
  const m = html.match(/__HHJX_BOOTSTRAP__\s*=\s*(\{[\s\S]*?\})\s*;/);
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch (e) {
    return null;
  }
}

// 真实播放 URL 解析
async function resolvePlayback(playPath) {
  // 1) 播放页 -> iframe
  const html = await getPage(playPath);
  if (!html) return { url: '', msg: '播放页获取失败（站点不稳定，请稍后重试）' };
  const iframe = html.match(/<iframe[^>]*src=["']([^"']+)["']/i);
  if (!iframe) return { url: '', msg: '未找到播放框（页面结构可能已改版）' };
  const playerUrl = resolveUrl(activeHost + playPath, iframe[1]);
  const pu = splitUrl(playerUrl);
  if (!pu.host) return { url: '', msg: '播放地址无效' };
  const playerOrigin = (pu.scheme || 'https') + '://' + pu.host;
  const apiUrl = playerOrigin + '/api/parse';

  // 2) 取 player 页 + 引导数据（forceFresh 加随机参数，避免拿到过期校验数据）
  async function loadBoot(forceFresh) {
    const sep = playerUrl.indexOf('?') >= 0 ? '&' : '?';
    const target = forceFresh ? (playerUrl + sep + '_=' + Date.now()) : playerUrl;
    const r = await httpAsync(target, {
      method: 'GET',
      headers: { 'User-Agent': UA, Referer: activeHost + playPath, 'Cache-Control': 'no-cache' },
      timeout: TIMEOUT,
    });
    if (!r || !r.content) return null;
    let boot = parseBootstrap(r.content);
    if (!boot || !boot.url) {
      const legacy = parsePlayerData(r.content);
      if (legacy && legacy.url) boot = legacy;
    }
    return boot && boot.url ? boot : null;
  }

  // 3) POST /api/parse
  async function postParse(boot, cf) {
    const body = { url: boot.url, t: boot.t, key: boot.key, client_fallback: cf };
    // 用 body 传原始 JSON 字符串（App 与同构测试台都支持；data 对象在部分宿主不会被序列化）
    const res = await httpAsync(apiUrl, {
      method: 'POST',
      headers: { 'User-Agent': UA, Referer: playerUrl, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      timeout: 20000,
    });
    if (!res || !res.content) return null;
    try {
      return JSON.parse(res.content);
    } catch (e) {
      return null;
    }
  }

  const usable = function (data) {
    if (!data || parseInt(data.code, 10) !== 200 || !data.url) return '';
    const u = String(data.url);
    if (!/^https?:\/\//i.test(u)) return '';
    return u;
  };

  let boot = await loadBoot(false);
  if (!boot) return { url: '', msg: '播放器页面获取失败或未找到播放引导数据' };
  // 3.1 正常解析（优酷受限线路返回 ext=youku + base64，不可直接播放）
  let data = await postParse(boot, false);
  if (usable(data) && String(data.ext || '').toLowerCase() !== 'youku') {
    return { url: usable(data), msg: '' };
  }
  // 3.2 客户端兜底解析
  data = await postParse(boot, true);
  if (usable(data)) return { url: usable(data), msg: '' };
  // 3.3 刷新引导数据再试一次
  await sleep(600);
  const fresh = await loadBoot(true);
  if (fresh) {
    data = await postParse(fresh, true);
    if (usable(data)) return { url: usable(data), msg: '' };
  }
  return { url: '', msg: '解析失败，请换线路或稍后重试' };
}

function playResult(url, msg) {
  if (!url) return JSON.stringify({ parse: 0, url: '', header: videoHeader(), format: '', msg: msg || '解析失败，请换线路' });
  const out = { parse: 0, url: String(url), header: videoHeader() };
  out.format = guessFormat(out.url);
  if (msg) out.msg = msg;
  return JSON.stringify(out);
}

async function play(flag, id) {
  try {
    const raw = String(id == null ? '' : id).trim();
    if (!raw) return playResult('', '缺少播放地址');
    let path = raw;
    if (/^https?:\/\//i.test(raw)) path = pathWithQuery(raw);
    else if (raw.indexOf('/play/') === 0) path = raw;
    else path = '/play/' + raw.replace(/^\/+/, '').replace(/^vodplay\//i, '').replace(/\.html?$/i, '') + '.html';
    const r = await resolvePlayback(path);
    return playResult(r.url, r.msg);
  } catch (e) {
    return playResult('', '播放解析异常：' + String(e && e.message ? e.message : e));
  }
}

async function search(wd, quick, pg) {
  const page = pageOf(pg);
  const keyword = String(wd == null ? '' : wd).trim();
  if (!keyword) return JSON.stringify({ page: page, pagecount: 1, limit: 0, total: 0, list: [] });
  const needle = keyword.replace(/\s+/g, '').toLowerCase();
  const pick = function (vods) {
    const out = [];
    for (let i = 0; i < vods.length; i++) {
      if (String(vods[i].vod_name || '').replace(/\s+/g, '').toLowerCase().indexOf(needle) >= 0) out.push(vods[i]);
    }
    return out;
  };
  let hits = [];
  let requestOk = false;
  // 1) 站点真实搜索页
  try {
    const path = '/s----------.html?wd=' + encodeURIComponent(keyword);
    const html = await getPage(path);
    if (html) {
      requestOk = true;
      hits = pick(parseVods(html));
    }
  } catch (e) { /* 落到本地索引兜底 */ }
  // 2) 本地索引兜底（首页 + 常用分类页，并发快速取）
  if (!hits.length) {
    const paths = ['/', '/list/1.html', '/list/2.html', '/list/4.html'];
    const pages = await Promise.all(paths.map(function (p) { return fetchFast(p); }));
    for (let i = 0; i < pages.length; i++) {
      if (!pages[i]) continue;
      requestOk = true;
      const found = pick(parseVods(pages[i]));
      for (let j = 0; j < found.length; j++) hits.push(found[j]);
    }
  }
  if (!requestOk) {
    return JSON.stringify({
      page: page, pagecount: 1, limit: 0, total: 0,
      list: diagList('搜索请求失败：站点主域名当前不可用（Cloudflare 522/超时），请稍后重试。'),
    });
  }
  const seen = {};
  const unique = [];
  for (let i = 0; i < hits.length; i++) {
    if (seen[hits[i].vod_id]) continue;
    seen[hits[i].vod_id] = true;
    unique.push(hits[i]);
  }
  const pageCount = Math.max(1, Math.ceil(unique.length / 30));
  const list = page <= pageCount ? unique.slice((page - 1) * 30, page * 30) : [];
  markVersion(list);
  return JSON.stringify({
    page: page,
    pagecount: Math.max(pageCount, page),
    limit: 30,
    total: unique.length,
    list: list,
  });
}

/* --------------------------------- 导出 --------------------------------- */

export function __jsEvalReturn() {
  return { init, home, homeVod, category, detail, play, search };
}
