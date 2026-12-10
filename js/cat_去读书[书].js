/**
 * 去读书小说源（m.quduwx.net）—— App 端 cat 源（QuickJS 裸引擎契约）
 *
 * 站点事实（2026-11-29 实测）：
 *  - 站点仅 http 可用：https://m.quduwx.net 证书/443 不通，必须用 http。
 *  - 主站 m.quduwx.net 可用；www.quduwx.net / quduwx.net 的 /sort、/book、/html 同路径均 404，
 *    因此本源只写一个主域名，但保留 HOSTS 结构与缓存/诊断兜底（以后有同路径备域名可以直接加）。
 *  - 分类：/sort/{type_id}/{page}.html，每页 20 本；(第N/M页) 直接给出总页数。
 *  - 详情：/book/{book_id}/，og:novel:* 元信息 + 前 20 章目录 + select.pageselect 全目录页清单。
 *  - 目录页：/html/{book_id}/asc-{n}/，每页 20 章。
 *  - 正文：/html/{book_id}/{chapter_id}/；#novelcontent。
 *  - 长章分页：/html/{book_id}/{chapter_id}_{n}/；标题里带 (第n/m页)。
 *  - 搜索：POST /modules/article/search.php，表单字段 q。
 *  - 封面：可由书号推导 http://m.quduwx.net/files/article/image/{floor(id/1000)}/{id}/{id}s.jpg；
 *    分类页原图使用 www 域名，v3 统一改为 m 域名，并给缺图书使用 m 站 nocover 占位图。
 *
 * 阅读器契约（App 源码级核实）：
 *  - play() 返回 novel://{"title":...,"content":...} 才进小说阅读器。
 *  - 每条路由都必须返回 JSON 字符串。
 *  - 不使用 URL / URLSearchParams / fetch / TextEncoder / Buffer 等 Web API。
 */

const HOST = 'http://m.quduwx.net';
// 目前没有同路径备域名；数组结构保留，方便以后直接替换。
const HOSTS = [HOST];
let activeHost = HOST;

// 分类来自 /modules/article/sortselect.php 的 menu_nav
const CLASSES = [
  { type_id: '1', type_name: '玄幻魔法' },
  { type_id: '2', type_name: '武侠修真' },
  { type_id: '3', type_name: '都市言情' },
  { type_id: '4', type_name: '历史军事' },
  { type_id: '5', type_name: '侦探推理' },
  { type_id: '6', type_name: '网游动漫' },
  { type_id: '7', type_name: '科幻小说' },
  { type_id: '8', type_name: '恐怖灵异' },
  { type_id: '9', type_name: '言情小说' },
  { type_id: '10', type_name: '其他类型' },
  { type_id: '11', type_name: '经部' },
  { type_id: '12', type_name: '史书' },
  { type_id: '13', type_name: '子部' },
  { type_id: '14', type_name: '集部' },
  { type_id: '15', type_name: '四库之外' },
  { type_id: '16', type_name: '古典书籍' },
  { type_id: '17', type_name: '诗歌' },
  { type_id: '18', type_name: '宋词' }
];

const FLAG_FROM = '正文';
const COVER_VERSION = '20261130c';
const UA =
  'Mozilla/5.0 (Linux; Android 13; SM-S9080) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const PAGE_TIMEOUT = 9000; // 列表/详情单请求超时
const CATALOG_TIMEOUT = 6000; // 目录页小，超时短一点
const CHAPTER_TIMEOUT = 8000; // 长章页单请求超时
const PAGE_SIZE = 20; // 站点列表每页 20 本
const CATALOG_CONCURRENCY = 6; // 目录页并发（站点支持较好，别太高）
const DETAIL_BUDGET_MS = 6000; // 详情目录抓取预算：先返回，剩余后台补
const HTML_TTL = 600000; // HTML 缓存 10 分钟
const CHAPTER_TTL = 600000; // 正文缓存 10 分钟
const MAX_CHAPTER_PAGES = 30; // 单章长页上限
const MAX_BACKGROUND_PAGES = 300; // 后台补目录页上限，避免超大书无限抓
const STYLE_RECT = { type: 'rect', ratio: 0.75 };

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
  if (!res) res = absolute ? '/' : '';
  return res;
}

function resolveUrl(base, rel) {
  const s = String(rel == null ? '' : rel).trim();
  if (!s) return String(base || '');
  if (/^data:/i.test(s)) return '';
  const r = splitUrl(s);
  if (r.scheme) return s;
  const b = splitUrl(base);
  const scheme = b.scheme || 'http';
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
  return (u.scheme || 'http') + '://' + u.host + '/';
}

function pathWithQuery(url) {
  const u = splitUrl(url);
  if (!u.host) return String(url || '');
  return u.path + (u.query || '');
}

function toUrl(pathOrUrl) {
  const s = String(pathOrUrl == null ? '' : pathOrUrl).trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  const host = activeHost || HOST;
  return host + (s.charAt(0) === '/' ? s : '/' + s);
}

function normalizeSitePath(pathOrUrl) {
  const s = String(pathOrUrl == null ? '' : pathOrUrl).trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return pathWithQuery(s);
  return s.charAt(0) === '/' ? s : '/' + s;
}

/* ------------------------------- 文本工具 ------------------------------- */

const AMP = String.fromCharCode(38);

function decodeEntities(text) {
  return String(text == null ? '' : text)
    .replace(new RegExp(AMP + 'nbsp;', 'gi'), ' ')
    .replace(new RegExp(AMP + 'quot;', 'gi'), '"')
    .replace(new RegExp(AMP + 'apos;', 'gi'), "'")
    .replace(new RegExp(AMP + '#39;', 'gi'), "'")
    .replace(new RegExp(AMP + 'lt;', 'gi'), '<')
    .replace(new RegExp(AMP + 'gt;', 'gi'), '>')
    .replace(new RegExp(AMP + 'amp;', 'gi'), AMP);
}

function stripTags(html) {
  return decodeEntities(
    String(html == null ? '' : html)
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
  ).trim();
}

function firstMatch(text, re) {
  const m = String(text == null ? '' : text).match(re);
  return m ? m[1] : '';
}

function pageOf(value) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

function safeText(t) {
  return String(t == null ? '' : t).replace(new RegExp('[\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f]', 'g'), '');
}

function log(msg) {
  try {
    if (typeof console !== 'undefined' && console && typeof console.log === 'function') {
      console.log('[quduwx] ' + msg);
    }
  } catch (e) {
    // 忽略
  }
}

/* ------------------------------ 缓存与请求 ------------------------------ */

const pageCache = {};
const chapterCache = {};
const tocIndex = {};
const lastCategoryIds = {};

function headersFor(url, post) {
  const h = {
    'User-Agent': UA,
    Referer: originOf(url),
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9'
  };
  if (post) h['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
  return h;
}

/* 真并发请求（QuickJS 没有 Web API）：
 * App 的 req() 默认 async:false → 同步阻塞，只有 _http + complete 才是 OkHttp enqueue 真并发。
 * 这里抽象出 requestAsync：GET/POST 都能并发；宿主没有 _http 时退回 req。
 */
function requestAsync(url, options) {
  const opts = options || {};
  const ms = opts.timeout || PAGE_TIMEOUT;
  return new Promise(function (resolve) {
    let done = false;
    const finish = function (res) {
      if (done) return;
      done = true;
      resolve(res && typeof res === 'object' ? res : { code: '', headers: {}, content: '' });
    };
    try {
      if (typeof _http !== 'function') {
        finish(req(url, opts));
        return;
      }
      let timer = null;
      try {
        timer = setTimeout(function () {
          finish({ code: '', headers: {}, content: '' });
        }, ms + 1000);
      } catch (e) {
        // 老宿主没有 setTimeout 时忽略
      }
      const asyncOpts = {
        method: opts.method || 'GET',
        headers: opts.headers || headersFor(url),
        timeout: ms,
        complete: function (res) {
          try {
            if (timer) clearTimeout(timer);
          } catch (e) {
            // 忽略
          }
          finish(res);
        }
      };
      if (opts.body) asyncOpts.body = opts.body;
      _http(url, asyncOpts);
    } catch (e) {
      finish({ code: '', headers: {}, content: '' });
    }
  });
}

function responseBody(resp) {
  if (!resp || typeof resp !== 'object') return '';
  const body = typeof resp.content === 'string' ? resp.content : '';
  const code = resp.code === undefined || resp.code === null ? '' : String(resp.code);
  if (body && (!code || code === '200')) return body;
  return '';
}

async function httpGet(url, timeout) {
  try {
    const resp = await requestAsync(url, {
      method: 'GET',
      headers: headersFor(url),
      timeout: timeout || PAGE_TIMEOUT
    });
    const body = responseBody(resp);
    if (body) return body;
    // _http 异常/空 body 兜底：再用 req 同步试一次（老宿主或个别回调丢失）
    try {
      const retry = await req(url, {
        method: 'GET',
        headers: headersFor(url),
        timeout: timeout || PAGE_TIMEOUT
      });
      return responseBody(retry);
    } catch (e2) {
      return '';
    }
  } catch (e) {
    return '';
  }
}

async function httpHeadOk(url, timeout) {
  try {
    const resp = await requestAsync(url, {
      method: 'HEAD',
      headers: headersFor(url),
      timeout: timeout || PAGE_TIMEOUT
    });
    if (resp && String(resp.code) === '200') return true;
    // 老宿主没有 _http 时，requestAsync 已退回 req(HEAD)；这里只在状态码缺失时再试一次。
    if (resp && (resp.code === undefined || resp.code === null || resp.code === '')) {
      const retry = await req(url, {
        method: 'HEAD',
        headers: headersFor(url),
        timeout: timeout || PAGE_TIMEOUT
      });
      return !!retry && String(retry.code) === '200';
    }
  } catch (e) {
    // 忽略
  }
  return false;
}

async function httpPostForm(url, form, timeout) {
  const target = toUrl(url);
  if (!target) return '';
  const parts = [];
  for (const k in form) {
    if (Object.prototype.hasOwnProperty.call(form, k)) {
      parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(form[k] == null ? '' : form[k])));
    }
  }
  const body = parts.join('&');
  try {
    const resp = await requestAsync(target, {
      method: 'POST',
      headers: headersFor(target, true),
      body: body,
      timeout: timeout || PAGE_TIMEOUT
    });
    const text = responseBody(resp);
    if (text) return text;
    try {
      const retry = await req(target, {
        method: 'POST',
        headers: headersFor(target, true),
        body: body,
        timeout: timeout || PAGE_TIMEOUT
      });
      return responseBody(retry);
    } catch (e2) {
      return '';
    }
  } catch (e) {
    return '';
  }
}

/* 抓页面并缓存；只有真正拿到 HTML 才写缓存 */
async function getPage(pathOrUrl, timeout) {
  const raw = String(pathOrUrl == null ? '' : pathOrUrl).trim();
  if (!raw) return '';
  const full = /^https?:\/\//i.test(raw);
  const hosts = full ? [''] : HOSTS.slice();
  // 主域名优先；以后补进同路径备域名时会自动回退。
  for (let i = 0; i < hosts.length; i++) {
    const host = hosts[i];
    const url = full ? raw : host + (raw.charAt(0) === '/' ? raw : '/' + raw);
    const hit = pageCache[url];
    if (hit && Date.now() - hit.t < hit.ttl) return hit.html;
    const html = await httpGet(url, timeout);
    if (html) {
      pageCache[url] = { t: Date.now(), html: html, ttl: HTML_TTL };
      if (!full) activeHost = host;
      return html;
    }
  }
  return '';
}

/* 并发跑任务，带预算；预算到了不再启动新任务，在飞任务跑完后收口 */
function runPool(jobs, limit, budgetMs) {
  return new Promise(function (resolve) {
    let idx = 0;
    let active = 0;
    let stopped = false;
    let settled = false;
    const started = Date.now();
    function done() {
      if (settled) return;
      settled = true;
      resolve();
    }
    function launch() {
      while (!stopped && active < (limit || 1) && idx < jobs.length) {
        const job = jobs[idx++];
        active++;
        Promise.resolve()
          .then(job)
          .then(onSettle, onSettle);
      }
      if (active === 0) done();
    }
    function onSettle() {
      active--;
      if (!stopped && budgetMs && Date.now() - started > budgetMs) stopped = true;
      launch();
    }
    launch();
  });
}

/* -------------------------------- 页面解析 -------------------------------- */

function parseClasses() {
  return CLASSES.slice();
}

function resolveTypeId(tid) {
  const s = String(tid == null ? '' : tid).trim();
  for (let i = 0; i < CLASSES.length; i++) {
    if (String(CLASSES[i].type_id) === s) return String(CLASSES[i].type_id);
  }
  const norm = s.replace(/[\s　]/g, '');
  if (norm) {
    for (let i = 0; i < CLASSES.length; i++) {
      if (CLASSES[i].type_name.replace(/[\s　]/g, '') === norm) return String(CLASSES[i].type_id);
    }
  }
  const n = Number.parseInt(s, 10);
  if (Number.isFinite(n) && n >= 1 && n <= CLASSES.length) return String(CLASSES[n - 1].type_id);
  return s.replace(/[^0-9a-zA-Z_-]/g, '') || '1';
}

function resourceImageUrl(remote) {
  // 搜索结果已验证可直接显示；分类也统一使用同一主站的绝对图片地址。
  return String(remote || '').trim();
}

function imageWithVersion(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  return raw + (raw.indexOf('?') >= 0 ? '&' : '?') + 'v=' + COVER_VERSION;
}

function normalizeImageUrl(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  // 分类页原图使用 www.quduwx.net；统一换成已验证可显示的 m.quduwx.net。
  const fixed = raw.replace(/^http:\/\/(?:www\.)?quduwx\.net/i, activeHost);
  if (/^https?:\/\//i.test(fixed)) return fixed;
  return resolveUrl(activeHost + '/', fixed);
}

function derivedCoverUrl(bookId) {
  const id = String(bookId || '').replace(/[^0-9]/g, '');
  if (!id) return '';
  const dir = Math.floor(Number(id) / 1000);
  return activeHost + '/files/article/image/' + dir + '/' + id + '/' + id + 's.jpg';
}

function coverUrl(bookId) {
  return resourceImageUrl(imageWithVersion(derivedCoverUrl(bookId)));
}

function detailCoverUrl(bookId, sitePic) {
  const candidate = normalizeImageUrl(sitePic);
  if (candidate && candidate.indexOf('/nocover.') < 0) return resourceImageUrl(imageWithVersion(candidate));
  return coverUrl(bookId);
}

async function parseCategoryBooks(html, typeName) {
  const list = [];
  if (!html) return list;
  const seen = {};
  const probes = [];
  const parts = String(html).split('<div class="article">');
  for (let i = 1; i < parts.length; i++) {
    const seg = parts[i].slice(0, 2400);
    const bookM = seg.match(/<a[^>]+href=["']\/book\/(\d+)\/["'][^>]*>/);
    if (!bookM) continue;
    const bookId = bookM[1];
    if (!bookId || seen[bookId]) continue;
    seen[bookId] = true;
    const h6 = seg.match(/<h6>([\s\S]*?)<\/h6>/);
    const name = stripTags(h6 ? h6[1] : '') || ('书号 ' + bookId);
    const author = stripTags(firstMatch(seg, /<p class="author">([\s\S]*?)<\/p>/));
    const intro = stripTags(firstMatch(seg, /<p class="simple">([\s\S]*?)<\/p>/));
    const sitePic = firstMatch(seg, /<img[^>]+src=["']([^"']+)["']/i);
    const candidate = normalizeImageUrl(sitePic);
    const placeholder = !candidate || candidate.indexOf('/nocover.') >= 0;
    const derived = derivedCoverUrl(bookId);
    const item = {
      vod_id: '/book/' + bookId + '/',
      vod_name: name,
      vod_pic: imageWithVersion(placeholder ? candidate || (activeHost + '/modules/article/images/nocover.jpg') : candidate),
      vod_actor: author || '未知作者',
      vod_content: intro || '',
      vod_remarks: (typeName || '小说') + ' · v3',
      type_name: typeName || '',
      style: STYLE_RECT
    };
    if (placeholder && derived) {
      probes.push(async function () {
        // 列表偶尔误写 nocover；真实图存在就用真实图，否则保留 m 站占位图。
        if (await httpHeadOk(derived, 5000)) item.vod_pic = imageWithVersion(derived);
      });
    }
    list.push(item);
  }
  await runPool(probes, 6, 4000);
  return list;
}

function diagnosticList(reason) {
  return [
    {
      vod_id: '/book/0/',
      vod_name: '去读书：暂时取不到数据',
      vod_pic: '',
      vod_actor: '诊断信息',
      vod_content: reason,
      vod_remarks: '点开查看',
      style: STYLE_RECT
    }
  ];
}

function parsePageCount(html) {
  const m = String(html).match(/第(\d+)\/(\d+)页/);
  if (!m) return 1;
  const total = Number.parseInt(m[2], 10);
  return Number.isFinite(total) && total > 0 ? total : 1;
}

function bookIdOfPath(path) {
  const m = String(path || '').match(/\/(?:book|html)\/(\d+)\//);
  return m ? m[1] : '';
}

function normalizeBookPath(id) {
  let raw = String(id == null ? '' : id).trim();
  if (Array.isArray(raw)) raw = raw.length ? String(raw[0]).trim() : '';
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) raw = pathWithQuery(raw);
  const bookId = bookIdOfPath(raw);
  if (bookId) return '/book/' + bookId + '/';
  const only = raw.match(/(\d{2,})/);
  if (only) return '/book/' + only[1] + '/';
  return normalizeSitePath(raw);
}

function parseMeta(html) {
  const meta = {
    name: '',
    author: '',
    type: '',
    status: '',
    update: '',
    intro: '',
    cover: '',
    latestName: '',
    latestUrl: ''
  };
  if (!html) return meta;
  const s = String(html);
  meta.name = stripTags(firstMatch(s, /<meta property="og:novel:book_name" content="([\s\S]*?)"/i));
  if (!meta.name) meta.name = stripTags(firstMatch(s, /<meta property="og:title" content="([\s\S]*?)"/i));
  if (!meta.name) meta.name = stripTags(firstMatch(s, /<h3>([\s\S]*?)<\/h3>/i));
  meta.author = stripTags(firstMatch(s, /<meta property="og:novel:author" content="([\s\S]*?)"/i));
  if (!meta.author) meta.author = stripTags(firstMatch(s, /<p>作者：([\s\S]*?)<\/p>/));
  meta.status = stripTags(firstMatch(s, /<meta property="og:novel:status" content="([\s\S]*?)"/i));
  meta.update = stripTags(firstMatch(s, /<p>更新时间：([\s\S]*?)<\/p>/));
  if (!meta.update) meta.update = stripTags(firstMatch(s, /<meta property="og:novel:update_time" content="([\s\S]*?)"/i));
  meta.type = stripTags(firstMatch(s, /<p>类型：([\s\S]*?)<\/p>/));
  meta.intro = stripTags(firstMatch(s, /<div class="intro">([\s\S]*?)<\/div>/i));
  meta.cover = stripTags(firstMatch(s, /<meta property="og:image" content="([\s\S]*?)"/i));
  meta.latestName = stripTags(firstMatch(s, /<meta property="og:novel:latest_chapter_name" content="([\s\S]*?)"/i));
  meta.latestUrl = stripTags(firstMatch(s, /<meta property="og:novel:latest_chapter_url" content="([\s\S]*?)"/i));
  return meta;
}

function parseTocPagePaths(html) {
  const out = [];
  if (!html) return out;
  const re = /<option value="([^"]+)"[^>]*>/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const p = normalizeSitePath(m[1]);
    if (!p) continue;
    if (p.indexOf('/book/') >= 0 || p.indexOf('/html/') >= 0) {
      if (out.indexOf(p) < 0) out.push(p);
    }
  }
  return out;
}

function parseChapters(html, baseUrl, bookId) {
  const out = [];
  if (!html) return out;
  const marker = String(html).indexOf('<h3><a>正文</a>');
  if (marker < 0) return out;
  const ulStart = String(html).indexOf('<ul>', marker);
  if (ulStart < 0) return out;
  const ulEnd = String(html).indexOf('</ul>', ulStart);
  if (ulEnd < 0) return out;
  const seg = String(html).slice(ulStart, ulEnd);
  const re = /<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/g;
  let m;
  const seen = {};
  while ((m = re.exec(seg)) !== null) {
    const href = normalizeSitePath(m[1]);
    if (href.indexOf('/html/' + bookId + '/') !== 0) continue;
    const title = stripTags(m[2]) || '正文';
    if (!href || seen[href]) continue;
    seen[href] = true;
    out.push({ name: safeText(title), url: resolveUrl(baseUrl, href), path: href });
  }
  return out;
}

function parseChapterPageCountAndTitle(html) {
  const s = String(html || '');
  const title = stripTags(firstMatch(s, /<h1[^>]+id=["']chaptertitle["'][^>]*>([\s\S]*?)<\/h1>/i));
  const cnt = s.match(/第(\d+)\/(\d+)页/);
  const total = cnt ? Number.parseInt(cnt[2], 10) : 1;
  return { title: title, total: Number.isFinite(total) && total > 0 ? total : 1 };
}

function chapterContent(html) {
  const s = String(html || '');
  const m = s.match(/<div[^>]+id=["']novelcontent["'][^>]*>([\s\S]*?)<\/div>/i);
  if (!m) return '';
  let text = m[1];
  text = text.replace(/<script[\s\S]*?<\/script>/gi, ' ');
  text = text.replace(/<br\s*\/?>\s*<br\s*\/?>/gi, '\n\n');
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/<\/(p|div|h\d|li)>/gi, '\n');
  text = text.replace(/<[^>]+>/g, ' ');
  text = decodeEntities(text);
  text = text
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\(\s*第\d+\/\d+页\s*\)/g, '')
    .replace(/（\s*本章未完，请点击下一页继续阅读\s*）/g, '');
  const lines = text.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\s+$/g, '').replace(/^\s+/, '');
    if (line) out.push(line);
  }
  return out.join('\n');
}

function parseSearchBooks(html) {
  const list = [];
  if (!html) return list;
  const s = String(html);
  const at = s.indexOf('<div class="searchresult">');
  const seg = at >= 0 ? s.slice(at) : s;
  const re = /<p class="sone">([\s\S]*?)<\/p>/g;
  let m;
  const seen = {};
  while ((m = re.exec(seg)) !== null) {
    const inner = m[1];
    const href = firstMatch(inner, /<a[^>]+href=["']\/html\/(\d+)\/[^"']*["'][^>]*>/i);
    if (!href) continue;
    const bookId = href;
    if (!bookId || seen[bookId]) continue;
    seen[bookId] = true;
    const name = stripTags(firstMatch(inner, /<a[^>]+href=["']\/html\/\d+\/[^"']*["'][^>]*>([\s\S]*?)<\/a>/i));
    const author = stripTags(firstMatch(inner, /<span class="author">([\s\S]*?)<\/span>/i));
    list.push({
      vod_id: '/book/' + bookId + '/',
      vod_name: name || ('书号 ' + bookId),
      vod_pic: coverUrl(bookId),
      vod_actor: author || '未知作者',
      vod_content: '',
      vod_remarks: '搜索结果 · v3',
      style: STYLE_RECT
    });
  }
  return list;
}

/* ------------------------------ 目录缓存/拼接 ------------------------------ */

function parseToc(html, baseUrl, bookId) {
  return parseChapters(html, baseUrl, bookId);
}

function uniqueChapters(oldList, newList) {
  const out = oldList.slice();
  const seen = {};
  for (let i = 0; i < out.length; i++) seen[out[i].url] = true;
  for (let i = 0; i < newList.length; i++) {
    if (seen[newList[i].url]) continue;
    seen[newList[i].url] = true;
    out.push(newList[i]);
  }
  return out;
}

async function loadToc(paths, baseUrl, bookId) {
  const all = [];
  const seen = {};
  const jobs = paths.map(function (p) {
    return async function () {
      const html = await getPage(p, CATALOG_TIMEOUT);
      if (!html) return;
      const chapters = parseChapters(html, baseUrl, bookId);
      for (let i = 0; i < chapters.length; i++) {
        if (seen[chapters[i].url]) continue;
        seen[chapters[i].url] = true;
        all.push(chapters[i]);
      }
    };
  });
  await runPool(jobs, CATALOG_CONCURRENCY, DETAIL_BUDGET_MS);
  const pending = [];
  for (let i = 0; i < paths.length; i++) {
    const url = toUrl(paths[i]);
    if (!url || !pageCache[url]) pending.push(paths[i]);
  }
  return { chapters: all, pending: pending };
}

/* 超大书详情超时后，后台把剩余目录页补进缓存与 tocIndex；下次打开即可拿到完整目录。 */
function prefetchToc(tocKey, paths, baseUrl, bookId) {
  try {
    if (typeof _http !== 'function' || !paths || !paths.length) return;
    const list = paths.slice(0, MAX_BACKGROUND_PAGES);
    const jobs = list.map(function (p) {
      return async function () {
        const html = await getPage(p, CATALOG_TIMEOUT);
        if (!html) return;
        const chapters = parseChapters(html, baseUrl, bookId);
        const hit = tocIndex[tocKey];
        if (hit) hit.chapters = uniqueChapters(hit.chapters || [], chapters);
      };
    });
    const task = runPool(jobs, CATALOG_CONCURRENCY, 0);
    if (task && typeof task.catch === 'function') task.catch(function () {});
  } catch (e) {
    // 忽略
  }
}

/* -------------------------------- 六个路由 -------------------------------- */

function init(cfg) {
  try {
    if (cfg && cfg.skey) {
      for (const k in pageCache) delete pageCache[k];
      for (const k in chapterCache) delete chapterCache[k];
      for (const k in tocIndex) delete tocIndex[k];
      for (const k in lastCategoryIds) delete lastCategoryIds[k];
    }
  } catch (e) {
    // 忽略
  }
  return true;
}

async function home() {
  return JSON.stringify({ class: parseClasses(), filters: {} });
}

async function homeVod() {
  return JSON.stringify({ list: [] });
}

async function category(tid, pg) {
  const page = pageOf(pg);
  const typeId = resolveTypeId(tid);
  let typeName = '';
  for (let i = 0; i < CLASSES.length; i++) {
    if (String(CLASSES[i].type_id) === String(typeId)) {
      typeName = CLASSES[i].type_name;
      break;
    }
  }
  const path = '/sort/' + encodeURIComponent(typeId) + '/' + page + '.html';
  let html = '';
  try {
    html = await getPage(path, PAGE_TIMEOUT);
  } catch (e) {
    html = '';
  }
  if (!html) {
    return JSON.stringify({
      page: page,
      pagecount: Math.max(page + 1, 2),
      limit: PAGE_SIZE,
      total: 0,
      list: diagnosticList('分类请求失败：' + path)
    });
  }
  const realTotal = parsePageCount(html);
  const books = await parseCategoryBooks(html, typeName);
  if (page > realTotal || !books.length) {
    return JSON.stringify({ page: page, pagecount: Math.max(realTotal, 1), limit: PAGE_SIZE, total: realTotal * PAGE_SIZE, list: [] });
  }
  // 站点相邻页会有重复书：按上一页原始列表过滤
  const prev = page > 1 ? lastCategoryIds[typeId + ':' + (page - 1)] : null;
  let list = books;
  if (prev && prev.length) {
    list = books.filter(function (v) {
      return prev.indexOf(v.vod_id) < 0;
    });
  }
  lastCategoryIds[typeId + ':' + page] = books.map(function (v) { return v.vod_id; });
  return JSON.stringify({
    page: page,
    pagecount: Math.max(realTotal, page),
    limit: PAGE_SIZE,
    total: realTotal * PAGE_SIZE,
    list: list
  });
}

async function detail(id) {
  try {
    const path = normalizeBookPath(id);
    if (!path || path.indexOf('/book/') < 0) return JSON.stringify({ list: [] });
    const bookId = bookIdOfPath(path);
    if (!bookId) return JSON.stringify({ list: [] });
    const html = await getPage(path, PAGE_TIMEOUT);
    if (!html) {
      return JSON.stringify({
        list: [
          {
            vod_id: path,
            vod_name: '去读书：详情请求失败',
            vod_pic: coverUrl(bookId),
            vod_actor: '诊断信息',
            vod_content: '详情页请求失败：' + path,
            vod_remarks: '点开查看',
            vod_play_from: FLAG_FROM,
            vod_play_url: '',
            style: STYLE_RECT
          }
        ]
      });
    }
    const meta = parseMeta(html);
    const metaIntact = !!meta.name;
    let chapters = [];
    const cachedToc = tocIndex[path];
    const tocFresh = !!cachedToc && !!cachedToc.chapters && Date.now() - cachedToc.t < HTML_TTL;
    if (tocFresh) {
      chapters = cachedToc.chapters;
    } else {
      const first = parseChapters(html, activeHost + '/', bookId);
      chapters = first;
      const tocPaths = parseTocPagePaths(html);
      const rest = tocPaths.filter(function (p) { return p !== path; });
      let pending = [];
      if (rest.length) {
        const loaded = await loadToc(rest, activeHost + '/', bookId);
        chapters = uniqueChapters(first, loaded.chapters);
        pending = loaded.pending || [];
      }
      tocIndex[path] = { t: Date.now(), chapters: chapters };
      if (pending.length) prefetchToc(path, pending, activeHost + '/', bookId);
    }
    // 目录抓取因预算被截断时，至少把最新章节挂到末尾，保证能读最新
    if (meta.latestName && meta.latestUrl) {
      const latestPath = normalizeSitePath(meta.latestUrl);
      const hasLatest = chapters.some(function (c) { return c.path === latestPath; });
      if (!hasLatest) {
        chapters.push({ name: safeText(meta.latestName), url: resolveUrl(activeHost + '/', latestPath), path: latestPath });
      }
    }
    const eps = [];
    const epsSeen = {};
    for (let i = 0; i < chapters.length; i++) {
      const key = chapters[i].url;
      if (epsSeen[key]) continue;
      epsSeen[key] = true;
      const name = String(chapters[i].name || '正文').replace(/[$#]/g, function (ch) {
        return ch === '$' ? '＄' : '＃';
      });
      eps.push(name + '$' + chapters[i].url);
    }
    const vod = {
      vod_id: path,
      vod_name: meta.name || ('书号 ' + bookId),
      vod_pic: detailCoverUrl(bookId, meta.cover),
      vod_actor: meta.author || '未知作者',
      vod_content: meta.intro || '',
      vod_remarks: meta.status || '',
      vod_year: meta.update || '',
      type_name: meta.type || '',
      vod_play_from: FLAG_FROM,
      vod_play_url: eps.join('#'),
      style: STYLE_RECT
    };
    if (!metaIntact) vod.vod_name = '未知书籍';
    return JSON.stringify({ list: [vod] });
  } catch (e) {
    return JSON.stringify({ list: [] });
  }
}

function chapterPathOf(id) {
  let raw = String(id == null ? '' : id).trim();
  if (Array.isArray(raw)) raw = raw.length ? String(raw[0]).trim() : '';
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) raw = pathWithQuery(raw);
  raw = normalizeSitePath(raw);
  const m = raw.match(/(\/html\/\d+\/\d+(?:_\d+)?)\/?$/);
  if (m) return m[1];
  const m2 = raw.match(/(html\/\d+\/\d+(?:_\d+)?)\/?$/);
  if (m2) return '/' + m2[1];
  return raw;
}

function stripChapterHead(text, title) {
  if (!text || !title) return text || '';
  const lines = String(text).split('\n');
  if (lines.length && lines[0].replace(/\s+/g, '').indexOf(String(title).replace(/\s+/g, '')) >= 0) {
    lines.shift();
  }
  return lines.join('\n');
}

function novelResult(title, content, msg) {
  if (!content) {
    return JSON.stringify({ parse: 0, url: '', msg: msg || '正文获取失败', header: { 'User-Agent': UA } });
  }
  const payload = { title: title || '正文', content: content };
  return JSON.stringify({
    parse: 0,
    url: 'novel://' + JSON.stringify(payload),
    header: { 'User-Agent': UA }
  });
}

async function buildChapterPayload(path) {
  const hit = chapterCache[path];
  if (hit && Date.now() - hit.t < CHAPTER_TTL) return hit.payload;
  let html = await getPage(path + '/', CHAPTER_TIMEOUT);
  if (!html) return null;
  let info = parseChapterPageCountAndTitle(html);
  let content = chapterContent(html);
  // 先看标题里的 (第n/m页)，再按顺序并发抓剩余页；站点支持适度并发
  if (info.total > 1) {
    const pages = [];
    for (let i = 2; i <= Math.min(info.total, MAX_CHAPTER_PAGES); i++) pages.push(i);
    const jobs = pages.map(function (n) {
      return async function () {
        const p = path + '_' + n + '/';
        const h = await getPage(p, CHAPTER_TIMEOUT);
        if (!h) return;
        const c = stripChapterHead(chapterContent(h), info.title);
        if (c) content += '\n' + c;
      };
    });
    await runPool(jobs, 3, 10000);
  }
  if (!content) return null;
  const payload = { title: info.title, content: content };
  chapterCache[path] = { t: Date.now(), payload: payload };
  return payload;
}

async function play(flag, id) {
  try {
    const path = chapterPathOf(id);
    if (!path || path.indexOf('/html/') < 0) return novelResult('', '', '章节地址格式不正确');
    const payload = await buildChapterPayload(path);
    if (!payload || !payload.content) return novelResult('', '', '章节页获取失败或正文为空');
    // 后台预取下一章：App 切章仍走 play()，缓存命中后翻页无网络等待
    prefetchNextChapter(path);
    return novelResult(payload.title, payload.content);
  } catch (e) {
    return novelResult('', '', '章节解析异常');
  }
}

function chapterUrlsForNext(path) {
  const book = String(path || '').match(/^\/html\/(\d+)\//);
  if (!book) return [];
  for (const key in tocIndex) {
    if (Object.prototype.hasOwnProperty.call(tocIndex, key)) {
      const item = tocIndex[key];
      const list = item.chapters || [];
      for (let i = 0; i < list.length; i++) {
        if (list[i].path && list[i].path.indexOf('_') < 0 && list[i].path.replace(/\/$/, '') === String(path).replace(/\/$/, '')) {
          const next = list[i + 1];
          if (next && next.path) return [String(next.path).replace(/\/$/, '')];
          return [];
        }
      }
    }
  }
  return [];
}

function prefetchNextChapter(path) {
  try {
    if (typeof _http !== 'function') return;
    const nexts = chapterUrlsForNext(path);
    if (!nexts.length) return;
    const p = buildChapterPayload(nexts[0]);
    if (p && typeof p.catch === 'function') p.catch(function () {});
  } catch (e) {
    // 忽略
  }
}

async function search(wd, quick, pg) {
  const page = pageOf(pg);
  const keyword = String(wd == null ? '' : wd).trim();
  if (!keyword) {
    return JSON.stringify({ page: page, pagecount: 1, limit: PAGE_SIZE, total: 0, list: [] });
  }
  let html = '';
  let fetched = false;
  try {
    html = await httpPostForm('/modules/article/search.php', { q: keyword }, PAGE_TIMEOUT);
    if (html) fetched = true;
  } catch (e) {
    fetched = false;
  }
  if (!fetched || !html) {
    return JSON.stringify({
      page: page,
      pagecount: 1,
      limit: PAGE_SIZE,
      total: 1,
      list: diagnosticList('搜索请求失败：' + keyword)
    });
  }
  const books = parseSearchBooks(html);
  const total = books.length;
  if (!total) {
    return JSON.stringify({ page: page, pagecount: 1, limit: PAGE_SIZE, total: 0, list: [] });
  }
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const start = (page - 1) * PAGE_SIZE;
  const list = page <= pageCount ? books.slice(start, start + PAGE_SIZE) : [];
  return JSON.stringify({
    page: page,
    pagecount: pageCount,
    limit: PAGE_SIZE,
    total: total,
    list: list
  });
}

/* --------------------------------- 导出 --------------------------------- */

export function __jsEvalReturn() {
  return { init, home, homeVod, category, detail, play, search };
}