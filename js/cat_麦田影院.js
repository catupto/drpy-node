/*
 * 麦田影院（mtyy2.cc）CatVod 点播源
 * 目标引擎：App 内置 QuickJS（js/lib/spider.js 契约）
 *
 * 【App 契约要点（已对照 App 源码核实）】
 *  - 导出 export function __jsEvalReturn() → { init, home, homeVod, category, detail, play, search }
 *    （App 的 js/lib/spider.js 也接受 export default，但必须是 {home,category,...} 函数集合）
 *  - 所有路由必须返回 JSON 字符串
 *  - 网络用全局 req(url, options) → { code, headers, content }，content 为字符串
 *  - 引擎只有 pd/req/_http/joinUrl/pdfh/aesX... 等原生全局，**没有 URL / URLSearchParams**
 *  - 可用模块仅 assets://js/lib/*（cat.js / crypto-js.js / cheerio.min.js / http.js / gbk.js）
 *
 * 【本次修复】
 *  1) 删除全部 new URL() 调用（致命）：
 *     App 的 QuickJS 没有 URL 全局，旧版 absUrl() 内部抛 ReferenceError 被 catch 吞掉 → 返回空串
 *     → 每条线路的剧集地址都是空的 → App 拿空 id 去 play → 所有线路都不能播。
 *     现改为自带的纯 JS URL 解析/拼接（splitUrl / normalizePath / resolveUrl / originOf）。
 *  2) 按需求去掉推荐页：home() 不再返回 list，homeVod() 返回空列表（App 会用 homeVod 覆盖 home.list）。
 *  3) 播放结果补 format=application/vnd.apple.mpegurl：
 *     media3 会用 MediaItem 的 mimeType 选解析器，NB 线路的地址没有 .m3u8 后缀且
 *     Content-Type 是 application/octet-stream，不给 mimeType 会被判为“不支持该格式”。
 *  4) 线路名/备注解析更干净；所有路由 try/catch，异常也返回合法 JSON。
 *
 * 【站点结构（苹果 CMS 10 + ds6 模板）】
 *  分类  /vodtype/<tid>.html        26短剧 1电影 2电视剧 4动漫 3综艺
 *  列表  div.public-list-box 卡片：a.public-list-exp[title] + img[data-src] + span.public-list-prb
 *  详情  /voddetail/<id>.html        .this-desc-title / .this-pic-bj / .this-desc-info / .anthology-*
 *  播放  /vodplay/<id>-<sid>-<nid>.html → var player_data={...}
 *         1) url 为 http 开头 → 直链 m3u8
 *         2) url 为 FLAG-XMYAES...（NB 源）→ /static/player/art.php 两步换流
 *            ?get_signed_url=1&url=... → signed_url → jmurl（getM3u8 接口，地址带时效）
 *
 * 【站点限制（已实测）】
 *  - /vodshow/... 筛选列表页与 /vodsearch/... 搜索页服务端返回空模板，
 *    所以分类统一走 /vodtype/<tid>.html 并在客户端分页，搜索走本地全库索引兜底。
 *  - 根域 mtyy2.cc 解析到 0.0.0.0，必须带 www，另备 7 个可用域名。
 */

const HOSTS = [
  'https://www.mtyy4.cc',
  'https://www.mtyy5.cc',
  'https://www.mtyy6.cc',
  'https://www.mtyy7.cc',
  'https://www.mtyy8.cc',
  'https://www.mtyy8.com',
  'https://www.mtyy9.com',
  'https://www.mtyy2.cc',
];

const CLASS_FALLBACK = [
  { type_id: '2', type_name: '电视剧' },
  { type_id: '1', type_name: '电影' },
  { type_id: '4', type_name: '动漫' },
  { type_id: '3', type_name: '综艺' },,
  { type_id: '26', type_name: '短剧' },
];

const PLAYER_API = '/static/player/art.php';
const PLAYER_API_BAK = '/static/player/pdzy.php';
const UA =
  'Mozilla/5.0 (Linux; Android 13; SM-S9080) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const TIMEOUT = 15000;
const PAGE_SIZE = 30;
const HTML_TTL = 300000;
const INDEX_TTL = 300000;
const MIME_HLS = 'application/vnd.apple.mpegurl';

let activeHost = HOSTS[0];

/* ------------------------- 纯 JS URL 工具（无 URL 全局） ------------------------- */

// 拆成 { scheme, host, path, query, hash }，不依赖 new URL
function splitUrl(raw) {
  const s = String(raw == null ? '' : raw).trim();
  const m = s.match(/^([A-Za-z][A-Za-z0-9+.\-]*):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/);
  if (m) return { scheme: m[1], host: m[2], path: m[3] || '', query: m[4] || '', hash: m[5] || '' };
  const p = s.match(/^\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/);
  if (p) return { scheme: '', host: p[1], path: p[2] || '', query: p[3] || '', hash: p[4] || '' };
  const r = s.match(/^([^?#]*)(\?[^#]*)?(#.*)?$/);
  return { scheme: '', host: '', path: r[1] || '', query: r[2] || '', hash: r[3] || '' };
}

// 处理 . 与 ..，保留首尾斜杠语义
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
  if (!res) res = absolute ? '/' : '';
  return res;
}

// 以 base 为基准解析 rel（等价于 new URL(rel, base).toString()）
function resolveUrl(base, rel) {
  const s = String(rel == null ? '' : rel).trim();
  if (!s) return String(base || '');
  if (/^data:/i.test(s)) return '';
  const r = splitUrl(s);
  if (r.scheme) return s; // 绝对地址或 data:/mailto: 之类，直接用
  const b = splitUrl(base);
  const scheme = b.scheme || 'https';
  const host = r.host || b.host;
  if (!host) return s;
  let path = r.path || '';
  if (!r.host) {
    if (path.charAt(0) !== '/') {
      const bp = b.path || '/';
      const cut = bp.lastIndexOf('/');
      path = (cut >= 0 ? bp.slice(0, cut + 1) : '/') + path;
    }
    path = normalizePath(path);
  }
  return scheme + '://' + host + path + (r.query || '') + (r.hash || '');
}

function originOf(url) {
  const u = splitUrl(url);
  if (!u.host) return activeHost + '/';
  return (u.scheme || 'https') + '://' + u.host + '/';
}

// 取 url 的 path + query（用于把绝对地址还原成站内相对路径）
function pathWithQuery(url) {
  const u = splitUrl(url);
  if (!u.host) return String(url || '');
  return u.path + (u.query || '');
}

/* ------------------------------- 基础工具 ------------------------------- */

function decodeEntities(text) {
  const AMP = String.fromCharCode(38);
  return String(text == null ? '' : text)
    .replace(new RegExp(AMP + 'nbsp;', 'gi'), ' ')
    .replace(new RegExp(AMP + 'quot;', 'gi'), '"')
    .replace(new RegExp(AMP + 'apos;', 'gi'), "'")
    .replace(new RegExp(AMP + '#39;', 'gi'), "'")
    .replace(new RegExp(AMP + 'lt;', 'gi'), '<')
    .replace(new RegExp(AMP + 'gt;', 'gi'), '>')
    .replace(new RegExp(AMP + 'amp;', 'gi'), '&');
}
function stripTags(html) {
  return decodeEntities(
    String(html == null ? '' : html)
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
  ).trim();
}

function pageOf(value) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

function siteHeaders(url, accept) {
  return {
    'User-Agent': UA,
    Referer: originOf(url),
    Accept: accept || 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9',
  };
}

function videoHeader(url) {
  // 实测：所有线路的 m3u8 与分片在“不带 Referer”时都能正常 200。
  // NB 线路分片会 302 跳到小红书 CDN（sns-open-qc.xhscdn.com），
  // OkHttp 跨域跳转不会丢掉 Referer，带 Referer 会被判盗链直接 403。
  // 因此播放只给 UA，不给 Referer。
  return { 'User-Agent': UA };
}

// 猜媒体类型，给 media3 选解析器用
function guessFormat(url) {
  const u = String(url || '').toLowerCase().split('?')[0];
  if (u.indexOf('.m3u8') >= 0 || u.indexOf('/m3u8') >= 0) return MIME_HLS;
  if (u.indexOf('.mpd') >= 0) return 'application/dash+xml';
  if (u.indexOf('.mp4') >= 0) return 'video/mp4';
  return '';
}

/* ------------------------------ 请求层（域名回退） ------------------------------ */

const pageCache = {};

function cacheGet(key) {
  const hit = pageCache[key];
  if (hit && Date.now() - hit.t < HTML_TTL) return hit.html;
  return '';
}

function cacheSet(key, html) {
  pageCache[key] = { t: Date.now(), html: html };
}

function cacheClear() {
  for (const k in pageCache) {
    if (Object.prototype.hasOwnProperty.call(pageCache, k)) delete pageCache[k];
  }
}

async function httpGet(url) {
  const resp = await req(url, {
    method: 'GET',
    headers: siteHeaders(url),
    timeout: TIMEOUT,
  });
  if (!resp) return '';
  if (typeof resp.content === 'string') return resp.content;
  if (resp.content !== undefined && resp.content !== null) return String(resp.content);
  return '';
}

async function getPage(pathOrUrl) {
  const isFull = /^https?:\/\//i.test(pathOrUrl);
  const url = isFull ? pathOrUrl : activeHost + (pathOrUrl.charAt(0) === '/' ? pathOrUrl : '/' + pathOrUrl);
  const hit = cacheGet(url);
  if (hit) return hit;
  let html = '';
  try {
    html = await httpGet(url);
  } catch (e) {
    html = '';
  }
  if (!html && !isFull) {
    for (let i = 0; i < HOSTS.length; i++) {
      const host = HOSTS[i];
      if (host === activeHost) continue;
      try {
        const body = await httpGet(host + pathOrUrl);
        if (body) {
          activeHost = host;
          html = body;
          break;
        }
      } catch (e) {
        // 换下一个域名
      }
    }
  }
  if (html) cacheSet(url, html);
  return html;
}

/* -------------------------------- 页面解析 -------------------------------- */

// 卡片：<a ... href="/voddetail/<id>.html" ... title="片名"> + 紧随其后的 data-src 封面 / 备注
function parseVods(html) {
  const list = [];
  const seen = {};
  if (!html) return list;
  const re = /<a([^>]*href=["']\/voddetail\/(\d+)\.html["'][^>]*)>/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const attrs = m[1];
    const id = m[2];
    if (seen[id]) continue;
    const titleMatch = attrs.match(/title=["']([^"']*)["']/);
    const name = titleMatch ? stripTags(titleMatch[1]) : '';
    if (!name) continue;
    const win = html.substr(m.index + m[0].length, 520);
    let pic = '';
    const dataSrc = win.match(/data-src=["']([^"']+)["']/);
    if (dataSrc) pic = resolveUrl(activeHost + '/', dataSrc[1]);
    if (!pic) {
      const src = win.match(/src=["']([^"']+)["']/);
      if (src && src[1].indexOf('data:') !== 0) pic = resolveUrl(activeHost + '/', src[1]);
    }
    let remarks = '';
    const prb = win.match(/<span[^>]*class=["'][^"']*public-list-prb[^"']*["'][^>]*>([^<]{1,40})<\/span>/);
    if (prb) remarks = stripTags(prb[1]);
    if (!remarks) {
      const prt = win.match(/<span[^>]*class=["'][^"']*public-list-prt[^"']*["'][^>]*>([^<]{1,40})<\/span>/);
      if (prt) remarks = stripTags(prt[1]);
    }
    seen[id] = true;
    list.push({
      vod_id: id,
      vod_name: name,
      vod_pic: pic,
      vod_remarks: remarks,
    });
  }
  return list;
}

// 分类导航：<a ... href="/vodtype/<id>.html" ...>名称</a>
function parseClasses(html) {
  const out = [];
  const seen = {};
  if (!html) return out;
  const re = /<a([^>]*href=["']\/vodtype\/(\d+)\.html["'][^>]*)>([\s\S]{0,120}?)<\/a>/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const id = m[2];
    const name = stripTags(m[3]);
    if (!name || seen[id] || name.length > 10) continue;
    if (name.indexOf('首页') >= 0 || name.indexOf('登录') >= 0 || name.indexOf('注册') >= 0) continue;
    if (name.indexOf('推荐') >= 0 || name.indexOf('热门') >= 0) continue;
    seen[id] = true;
    out.push({ type_id: id, type_name: name });
  }
  return out;
}

// 详情页：线路名（anthology-tab）+ 每条线路的剧集（anthology-list-box）
// 剧集 id 统一存站内相对路径 /vodplay/xxx.html，播放时再拼当前可用域名
function parseLines(html) {
  const froms = [];
  const tabRe = /<div class=["']anthology-tab[^"']*["'][\s\S]{0,400}?swiper-wrapper["'][^>]*>([\s\S]*?)<\/div>/g;
  const tab = tabRe.exec(html);
  if (tab) {
    const aRe = /<a[^>]*class=["']swiper-slide["'][^>]*>([\s\S]*?)<\/a>/g;
    let a;
    while ((a = aRe.exec(tab[1])) !== null) {
      const text = stripTags(a[1]).replace(/\d+$/, '').trim();
      if (text) froms.push(text);
    }
  }
  const lines = [];
  const parts = html.split(/<div class=["']anthology-list-box[^"']*["'][^>]*>/);
  for (let i = 1; i < parts.length; i++) {
    const box = parts[i];
    const eps = [];
    const aRe = /<a[^>]*href=["']([^"']*\/vodplay\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/g;
    let a;
    while ((a = aRe.exec(box)) !== null) {
      const rawHref = a[1].trim();
      const name = stripTags(a[2]) || '正片';
      const href = rawHref.charAt(0) === '/' ? rawHref : pathWithQuery(resolveUrl(activeHost + '/', rawHref));
      eps.push(name + '$' + href);
    }
    if (eps.length) lines.push(eps.join('#'));
  }
  const names = [];
  for (let i = 0; i < lines.length; i++) {
    names.push(i < froms.length ? froms[i] : '线路' + (i + 1));
  }
  return { from: names.join('$$$') || '默认', url: lines.join('$$$') };
}

function parseDetail(html) {
  const vod = { vod_id: '', vod_name: '', vod_pic: '', vod_remarks: '', vod_content: '' };
  const title = html.match(/<div class=["']this-desc-title["'][^>]*>([\s\S]{0,200}?)<\/div>/);
  if (title) vod.vod_name = stripTags(title[1]);
  const bg = html.match(/<div class=["']this-pic-bj["'][^>]*style=["'][^"']*background-image:\s*url\((['"]?)([^'")]+)\1\)/i);
  if (bg) vod.vod_pic = resolveUrl(activeHost + '/', bg[2]);
  const info = html.match(/<div class=["']this-desc-info["'][^>]*>([\s\S]{0,600}?)<\/div>/);
  if (info) {
    const spans = info[1].match(/<span[^>]*>([\s\S]*?)<\/span>/g) || [];
    const parts = [];
    for (let i = 0; i < spans.length; i++) {
      const t = stripTags(spans[i]);
      if (t) parts.push(t);
    }
    // 结构：评分 | 地区 | 语言 | 清晰度
    if (parts.length) vod.vod_remarks = parts[0];
    if (parts.length > 1) vod.vod_area = parts[1];
    if (parts.length > 2) vod.vod_year = parts[2];
    if (parts.length > 3) vod.vod_remarks = parts[0] + ' ' + parts[3];
  }
  const tags = html.match(/<div class=["']this-desc-tags["'][^>]*>([\s\S]{0,400}?)<\/div>/);
  if (tags) {
    const spans = tags[1].match(/<span[^>]*>([\s\S]{0,60}?)<\/span>/g) || [];
    const parts = [];
    for (let i = 0; i < spans.length; i++) {
      const t = stripTags(spans[i]);
      if (t) parts.push(t);
    }
    vod.vod_class = parts.join(',');
  }
  const desc = html.match(/<div id=["']height_limit["'][^>]*>([\s\S]{0,6000}?)<\/div>/);
  if (desc) {
    vod.vod_content = stripTags(desc[1].replace(/<strong[\s\S]*?<\/strong>/g, ''));
  }
  const meta = html.match(/name=["']description["']\s+content=["']([^"']*)["']/);
  if (!vod.vod_content && meta) vod.vod_content = stripTags(meta[1]);
  return vod;
}

// player_data 平衡括号取 JSON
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

/* -------------------------------- 数据获取 -------------------------------- */

async function fetchHomeHtml() {
  return getPage('/');
}

async function fetchTypeHtml(tid) {
  return getPage('/vodtype/' + encodeURIComponent(tid) + '.html');
}

let indexCache = { t: 0, items: [] };
let indexJob = null;

// 搜索兜底索引：首页 + 各分类页
async function fetchIndex() {
  if (indexCache.items.length && Date.now() - indexCache.t < INDEX_TTL) return indexCache.items;
  if (indexJob) return indexJob;
  indexJob = (async () => {
    const items = [];
    const seen = {};
    // 并行拉取：首页 + 各分类页（串行要 6s 左右，并行 1~2s）
    const tasks = [fetchHomeHtml()];
    for (let i = 0; i < CLASS_FALLBACK.length; i++) {
      tasks.push(fetchTypeHtml(CLASS_FALLBACK[i].type_id));
    }
    const pages = await Promise.all(tasks);
    for (let i = 0; i < pages.length; i++) {
      const vods = parseVods(pages[i]);
      for (let j = 0; j < vods.length; j++) {
        if (seen[vods[j].vod_id]) continue;
        seen[vods[j].vod_id] = true;
        items.push(vods[j]);
      }
    }
    indexCache = { t: Date.now(), items: items };
    return items;
  })();
  try {
    return await indexJob;
  } finally {
    indexJob = null;
  }
}

/* -------------------------------- 六个路由 -------------------------------- */

function init(cfg) {
  try {
    const c = cfg || {};
    if (c.skey) cacheClear();
  } catch (e) {
    // 忽略
  }
  return true;
}

// 首页：只给分类，不要推荐页
async function home() {
  try {
    const html = await fetchHomeHtml();
    let classes = parseClasses(html);
    if (!classes.length) classes = CLASS_FALLBACK;
    return JSON.stringify({ class: classes, filters: {} });
  } catch (e) {
    return JSON.stringify({ class: CLASS_FALLBACK, filters: {} });
  }
}

// 无推荐页：返回空列表（App 用它覆盖 home 里的 list）
async function homeVod() {
  return JSON.stringify({ list: [] });
}

async function category(tid, pg) {
  try {
    const page = pageOf(pg);
    const html = await fetchTypeHtml(String(tid == null ? '1' : tid));
    const items = parseVods(html);
    const total = items.length;
    const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const start = (page - 1) * PAGE_SIZE;
    const list = page <= pageCount ? items.slice(start, start + PAGE_SIZE) : [];
    return JSON.stringify({
      page: page,
      pagecount: Math.max(pageCount, page),
      limit: PAGE_SIZE,
      total: total,
      list: list,
    });
  } catch (e) {
    return JSON.stringify({ page: pageOf(pg), pagecount: 1, limit: PAGE_SIZE, total: 0, list: [] });
  }
}

async function detail(id) {
  try {
    let raw = id;
    if (Array.isArray(raw)) raw = raw.length ? raw[0] : '';
    raw = String(raw == null ? '' : raw).trim();
    const vid = raw.match(/(\d+)/);
    const path = /^https?:\/\//i.test(raw) ? pathWithQuery(raw) : '/voddetail/' + (vid ? vid[1] : raw) + '.html';
    const html = await getPage(path);
    if (!html) return JSON.stringify({ list: [] });
    const vod = parseDetail(html);
    const lines = parseLines(html);
    vod.vod_id = vid ? vid[1] : raw;
    if (!vod.vod_name) vod.vod_name = '未知影片';
    vod.vod_play_from = lines.from;
    vod.vod_play_url = lines.url;
    return JSON.stringify({ list: [vod] });
  } catch (e) {
    return JSON.stringify({ list: [] });
  }
}

// 加密播放 id → signed_url → jmurl
async function resolveByApi(encId, endpoint) {
  try {
    const step1 = await httpGet(activeHost + endpoint + '?get_signed_url=1&url=' + encodeURIComponent(encId));
    if (!step1) return '';
    let signed = '';
    try {
      signed = (JSON.parse(step1) || {}).signed_url || '';
    } catch (e) {
      signed = '';
    }
    if (!signed) return '';
    const step2 = await httpGet(activeHost + endpoint + signed);
    if (!step2) return '';
    let parsed = {};
    try {
      parsed = JSON.parse(step2) || {};
    } catch (e) {
      parsed = {};
    }
    let jm = parsed.jmurl || parsed.url || parsed.m3u8 || '';
    if (!jm) return '';
    jm = jm.replace(/\\\//g, '/');
    if (jm.toLowerCase().indexOf('.m3u8') >= 0) return jm;
    // 某些源返回的是二次接口，再取一层
    const deep = await httpGet(jm);
    if (deep) {
      try {
        const obj = JSON.parse(deep) || {};
        const u2 = obj.url || obj.m3u8 || obj.jmurl || '';
        if (u2) return u2.replace(/\\\//g, '/');
      } catch (e) {
        const m = deep.match(/(https?:\/\/[^\s"'<>]+\.m3u8[^\s"'<>]*)/i);
        if (m) return m[1];
      }
    }
    return jm;
  } catch (e) {
    return '';
  }
}

// 播放结果统一出口
function playResult(url, msg) {
  if (!url) return JSON.stringify({ parse: 0, url: '', msg: msg || '解析失败，请换线路' });
  const header = videoHeader(url);
  const out = { parse: 0, url: url, header: header };
  out.Header = header; // 兼容部分 App 用 Header 字段
  const fmt = guessFormat(url);
  if (fmt) out.format = fmt;
  return JSON.stringify(out);
}

async function play(flag, id) {
  try {
    const raw = String(id == null ? '' : id).trim();
    if (!raw) return playResult('', '缺少播放地址');
    let path = raw;
    if (/^https?:\/\//i.test(raw)) {
      path = pathWithQuery(raw);
    } else if (raw.indexOf('/vodplay/') === 0) {
      path = raw;
    } else {
      path = '/vodplay/' + raw.replace(/^\/+/, '').replace(/^vodplay\//i, '').replace(/\.html?$/i, '') + '.html';
    }
    const html = await getPage(path);
    if (!html) return playResult('', '播放页获取失败');
    const data = parsePlayerData(html);
    if (!data) return playResult('', '未找到播放数据');
    const src = String(data.url || '');
    if (/^https?:\/\//i.test(src)) return playResult(src);
    if (src) {
      let real = await resolveByApi(src, PLAYER_API);
      if (!real) real = await resolveByApi(src, PLAYER_API_BAK);
      if (real) return playResult(real);
      return playResult('', '直链解析失败，请换线路');
    }
    return playResult('', '未提取到播放地址');
  } catch (e) {
    return playResult('', '播放解析异常');
  }
}

async function search(wd, quick, pg) {
  const page = pageOf(pg);
  const keyword = String(wd == null ? '' : wd).trim();
  if (!keyword) {
    return JSON.stringify({ page: page, pagecount: 1, limit: PAGE_SIZE, total: 0, list: [] });
  }
  let items = [];
  try {
    const enc = encodeURIComponent(keyword);
    const paths = ['/vodsearch/' + enc + '------------.html', '/vodsearch/-------------.html?wd=' + enc];
    for (let i = 0; i < paths.length; i++) {
      const html = await getPage(paths[i]);
      const found = parseVods(html);
      if (found.length) {
        items = found;
        break;
      }
    }
  } catch (e) {
    items = [];
  }
  if (!items.length) {
    const index = await fetchIndex();
    const needle = keyword.replace(/\s+/g, '').toLowerCase();
    items = index.filter(function (v) {
      return String(v.vod_name || '').replace(/\s+/g, '').toLowerCase().indexOf(needle) >= 0;
    });
  }
  const total = items.length;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const start = (page - 1) * PAGE_SIZE;
  const list = page <= pageCount ? items.slice(start, start + PAGE_SIZE) : [];
  return JSON.stringify({
    page: page,
    pagecount: Math.max(pageCount, page),
    limit: PAGE_SIZE,
    total: total,
    list: list,
  });
}

/* --------------------------------- 导出 --------------------------------- */

export function __jsEvalReturn() {
  return { init, home, homeVod, category, detail, play, search };
}
