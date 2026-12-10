/**
 * 书包网小说源（m.bokbao.net / www.bokbao.net）—— App 端 cat 源（QuickJS 裸引擎契约）
 *
 * 站点事实（实测）：
 *  - 双域名同路径：手机站 m.bokbao.net（卡片带封面/简介）、PC 站 www.bokbao.net（表格型列表，更快更稳）
 *  - Cloudflare 托管，单请求 1~25s 且频繁超时/截断；必须双域名互备 + 短超时 + 重试
 *  - 列表  /list/{slug}[/{pg}.html]
 *      手机站：<div id="sitebox"><dl> 卡片（dt>a>img 封面、dd>h3>a 书名、dd.book_other 作者/状态、dd.book_des 简介）
 *      PC  站：<div class="shulist"><ul><li class="one/two/three/four/six">…（three 里是书名+最新章，无封面）
 *  - 搜索  /search/?s={kw}    两站都是 <dl> 卡片，单页无分页
 *  - 详情  /novel/{a}/{b}/
 *      og:novel:* 元信息 + #bookintro 简介
 *      手机站目录：ul.bl-chapter-list，每页 200 章，select.toc-pager-select 列出全部目录页
 *      PC  站目录：div#readerlists>ul>li，每页 200 章，div.pages.toc-pager>select>option 列出全部目录页
 *  - 正文  /novel/{a}/{b}/{章}.html
 *      手机站正文容器 #YiJianZhan，PC 站 #content；段落均以 <br/><br/> 分隔
 *      长章分页 /novel/{a}/{b}/{章}/{页}.html（两站一致）
 *      章标题：手机站 .nr_title，PC 站 h1（均带 （n/m） 后缀）
 *
 * 阅读器契约（App 源码级核实 NovelRouter / WebReaderActivity）：
 *  - play() 返回 novel://{"title":..,"content":..} → 进小说阅读器而非播放器
 *  - 阅读器切章复用 play()，因此 play() 必须按章节 URL 换内容
 *
 * 硬规则：不用 URL/fetch/URLSearchParams/TextEncoder/Buffer；每条路由必须返回 JSON 字符串。
 */

const HOST_FULL = 'https://m.bokbao.net'; // 移动站：卡片信息最全（封面/简介）
const HOST_FAST = 'https://www.bokbao.net'; // PC 站：同路径、响应更快更稳（列表为表格型）

/* 分类 id 与名称来自 /category/ 页面（href=/list/{slug} + 名称），两站 slug 一致 */
const CLASSES = [
  { type_id: 'xuanhuan', type_name: '玄幻魔法' },
  { type_id: 'xianxia', type_name: '仙侠修真' },
  { type_id: 'dushi', type_name: '都市小说' },
  { type_id: 'lishi', type_name: '历史小说' },
  { type_id: 'kehuan', type_name: '科幻小说' },
  { type_id: 'wangyou', type_name: '网游小说' },
  { type_id: 'yanqing', type_name: '女生小说' },
  { type_id: 'qita', type_name: '其他小说' },
];

const FLAG_FROM = '正文';
const UA =
  'Mozilla/5.0 (Linux; Android 13; SM-S9080) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
/* req 的 timeout 单位毫秒，默认只有 10s；本站单请求 1~25s，必须放大 */
const TIMEOUT = 12000; // 单次请求超时（短一点，避免整页长时间白屏）
const CATALOG_TIMEOUT = 8000; // 目录页超时（目录页体量小，快速失败好过干等）
const PAGE_ROUNDS = 2; // 页面竞速轮数（都超时才重试一轮）
const CATALOG_CONCURRENCY = 6; // 后台补抓目录页的并发数（站点限流，别更高）
const CHAPTER_TIMEOUT = 6000; // 章节页单次尝试超时（正文页小，慢在 TTFB）
const CHAPTER_ROUNDS = 2; // 章节页竞速轮数（都超时才重试一轮，避免长章翻页把阅读器拖死）
const PLAY_BUDGET = 20000; // 单章总预算（毫秒）：超时就返回已取到的部分，别让阅读器一直转圈
const RETRY = 2; // 同一地址重试次数
const PREFER_FULL_MS = 9000; // 移动站结果等待窗口：在此之前拿到就优先用（带封面）
const PAGE_SIZE = 20; // 站点列表页每页本数
const MAX_CATALOG_PAGES = 12; // 后台补抓的目录页上限（每页 200 章，12 页 ≈ 2400 章）
const MAX_CHAPTER_PAGES = 32; // 单章分页上限
const HTML_TTL = 600000; // 页面缓存 10 分钟
/** App 的 Vod.style 是对象 {type,ratio}，发字符串会让 Result.fromJson 抛异常 */
const STYLE_RECT = { type: 'rect', ratio: 0.75 };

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
  if (r.scheme) return s; // 绝对地址直接返回
  const b = splitUrl(base);
  const scheme = b.scheme || 'https';
  const host = r.host || b.host;
  if (!host) return s;
  let path = r.path || '';
  if (!r.host) {
    if (path === '' && (r.query || r.hash)) {
      path = b.path || '/'; // 纯 query/fragment：保留 base 的完整路径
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
  if (!u.host) return HOST_FULL;
  return (u.scheme || 'https') + '://' + u.host;
}

// 取 url 的 path + query，把绝对地址还原成站内相对路径
function pathWithQuery(url) {
  const u = splitUrl(url);
  if (!u.host) return String(url || '');
  return u.path + (u.query || '');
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
    String(html == null ? '' : html).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ')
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

function log(msg) {
  try {
    if (typeof console !== 'undefined' && console && typeof console.log === 'function') {
      console.log('[bokbao] ' + msg);
    }
  } catch (e) {
    // 忽略
  }
}

// 站点静态文案被二次编码过（GBK→误当 UTF-8），中文导航会乱码；只要不动它们即可
function toParagraphs(frag) {
  let s = decodeEntities(frag);
  s = s.replace(/<br\s*\/?>\s*<br\s*\/?>/gi, '\n\n'); // 段间双 br → 段落
  s = s.replace(/<br\s*\/?>/gi, ' '); // 段内单 br → 软换行
  s = s.replace(/<\/(p|div|li|h\d)>/gi, '\n');
  s = s.replace(/<[^>]+>/g, '');
  const out = [];
  const lines = s.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].replace(/[ \t　]+/g, ' ').trim();
    if (t) out.push(t);
  }
  return out;
}

/* ------------------------------ 请求层 ------------------------------ */

function htmlHeaders(url) {
  return {
    'User-Agent': UA,
    Referer: originOf(url),
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9',
  };
}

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

function oneRequest(url, method, headers, body, timeout) {
  const opts = { method: method, headers: headers, timeout: timeout };
  if (body) opts.data = body;
  return req(url, opts);
}

/* 真并发请求（关键）：
 * App 的 js/lib/http.js 里 req() 默认 async:false → 走 Global.req 的 OkHttp execute()，
 * **阻塞 JS 线程**，所谓"两域名竞速"其实是串行；只有 _http + complete 回调才是 enqueue 真异步。
 * 猫源要并发抓多页（像 Python 源的线程池那样），必须自己走 _http 这条路。
 * 没有 _http 的宿主（测试台等）退回同步 req。
 */
function httpGetAsync(url, timeout) {
  const ms = timeout || TIMEOUT;
  return new Promise(function (resolve) {
    let done = false;
    const finish = function (res) {
      if (done) return;
      done = true;
      resolve(res && typeof res === 'object' ? res : { code: '', headers: {}, content: '' });
    };
    try {
      if (typeof _http !== 'function') {
        finish(oneRequest(url, 'GET', htmlHeaders(url), '', ms));
        return;
      }
      let timer = null;
      try {
        timer = setTimeout(function () {
          finish({ code: '', headers: {}, content: '' });
        }, ms + 1000);
      } catch (e) {
        // 无 setTimeout 时忽略
      }
      _http(url, {
        method: 'GET',
        headers: htmlHeaders(url),
        timeout: ms,
        complete: function (res) {
          try {
            if (timer) clearTimeout(timer);
          } catch (e) {
            // 忽略
          }
          finish(res);
        },
      });
    } catch (e) {
      finish({ code: '', headers: {}, content: '' });
    }
  });
}

// 单次请求，失败返回 ''（App 的 req 出错时返回 {code:'', content:''}，不抛异常）
async function httpGet(url, timeout) {
  try {
    let resp = await httpGetAsync(url, timeout);
    let code = resp && resp.code !== undefined && resp.code !== null ? String(resp.code) : '';
    let body = resp && typeof resp.content === 'string' ? resp.content : '';
    if (!body && code === '') {
      // _http 异步通道不可用（老宿主 / 异常）→ 退回同步 req 再试一次，保证源能用
      try {
        resp = await oneRequest(url, 'GET', htmlHeaders(url), '', timeout || TIMEOUT);
        code = resp && resp.code !== undefined && resp.code !== null ? String(resp.code) : '';
        body = resp && typeof resp.content === 'string' ? resp.content : '';
      } catch (e2) {
        // 忽略，走下面的空结果分支
      }
    }
    if (body) {
      log('GET ' + url + ' code=' + code + ' len=' + body.length);
      return body;
    }
    log('GET ' + url + ' EMPTY code=' + code);
  } catch (e) {
    log('GET ' + url + ' ERROR ' + (e && e.message ? e.message : e));
  }
  return '';
}

// 某个域名取一页（带重试）；成功返回 { html, base }，base 用于解析相对地址
async function tryHost(host, path, timeout) {
  const url = host + (path.charAt(0) === '/' ? path : '/' + path);
  const hit = cacheGet(url);
  if (hit) return { html: hit, base: host };
  for (let i = 0; i < RETRY; i++) {
    const html = await httpGet(url, timeout);
    if (html) {
      cacheSet(url, html);
      return { html: html, base: host };
    }
  }
  return null;
}

// 给 promise 加截止时间（QuickJS 全局有 setTimeout；没有则直接返回原 promise）
function withDeadline(promise, ms) {
  if (typeof setTimeout !== 'function') return promise;
  return new Promise(function (resolve) {
    let done = false;
    const timer = setTimeout(function () {
      if (done) return;
      done = true;
      resolve(null);
    }, ms);
    Promise.resolve(promise).then(
      function (v) {
        if (done) return;
        done = true;
        try {
          clearTimeout(timer);
        } catch (e) {
          // 忽略
        }
        resolve(v);
      },
      function () {
        if (done) return;
        done = true;
        try {
          clearTimeout(timer);
        } catch (e) {
          // 忽略
        }
        resolve(null);
      }
    );
  });
}

// 某个域名取一页，只试一次（目录页用：失败要快，不要把详情页拖成几分钟）
async function tryHostOnce(host, path, timeout) {
  const url = host + (path.charAt(0) === '/' ? path : '/' + path);
  const hit = cacheGet(url);
  if (hit) return { html: hit, base: host };
  const html = await httpGet(url, timeout);
  if (html) {
    cacheSet(url, html);
    return { html: html, base: host };
  }
  return null;
}

/**
 * 收口所有页面请求：站内相对路径 → HTML（双域名互备）
 *  - 移动站与 PC 站路径完全一致，可互相兜底
 *  - 优先等移动站（带封面/简介），超过窗口就用先到的 PC 站结果
 */
async function fetchPage(path, preferMs) {
  const waitMs = typeof preferMs === 'number' ? preferMs : PREFER_FULL_MS;
  const fullTask = tryHost(HOST_FULL, path);
  const fastTask = tryHost(HOST_FAST, path);
  const full = await withDeadline(fullTask, waitMs);
  if (full && full.html) return full;
  const fast = await fastTask;
  if (fast && fast.html) return fast;
  const late = await fullTask;
  if (late && late.html) return late;
  return null;
}

// 多个请求里取第一个成功者（竞速）
async function raceFirst(tasks) {
  return await new Promise(function (resolve) {
    let done = false;
    let pending = tasks.length;
    if (!pending) {
      resolve(null);
      return;
    }
    tasks.forEach(function (t) {
      t.then(
        function (r) {
          if (done) return;
          if (r && r.html) {
            done = true;
            resolve(r);
            return;
          }
          pending--;
          if (pending <= 0) resolve(null);
        },
        function () {
          if (done) return;
          pending--;
          if (pending <= 0) resolve(null);
        }
      );
    });
  });
}

// 竞速版抓页：两域名各发一次请求，谁先成功用谁；都超时再来一轮（详情页用，少干等）
async function fetchPageFast(path, rounds) {
  const total = typeof rounds === 'number' ? rounds : 2;
  for (let r = 0; r < total; r++) {
    const hit = await raceFirst([tryHostOnce(HOST_FULL, path, TIMEOUT), tryHostOnce(HOST_FAST, path, TIMEOUT)]);
    if (hit && hit.html) return hit;
  }
  return null;
}

// 正文页：两域名"单次尝试"竞速，谁先回用谁；都超时才再来一轮
async function fetchChapter(path, preferHost) {
  const hosts = [];
  if (preferHost) hosts.push(preferHost);
  if (preferHost !== HOST_FULL) hosts.push(HOST_FULL);
  if (preferHost !== HOST_FAST) hosts.push(HOST_FAST);
  for (let round = 0; round < CHAPTER_ROUNDS; round++) {
    const tasks = hosts.map(function (h) {
      return tryHostOnce(h, path, CHAPTER_TIMEOUT);
    });
    const hit = await raceFirst(tasks);
    if (hit && hit.html) return hit;
  }
  return null;
}

/* -------------------------------- 页面解析 -------------------------------- */

/* 卡片（手机站列表 / 两站搜索页）：
 * <dl><dt><a href="/novel/364/364894/"><img src="/files/.../48923s.jpg"/></a></dt>
 *     <dd><h3><a href="...">帝皇的告死天使</a></h3></dd>
 *     <dd class="book_other">莫格卓根<span>连载中</span></dd>
 *     <dd class="book_des"><a href="...">简介...</a></dd></dl>
 */
function parseCards(html, typeName, base) {
  const list = [];
  const seen = {};
  if (!html) return list;
  const root = base || HOST_FULL;
  const re = /<dl>([\s\S]*?)<\/dl>/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const seg = m[1];
    const href = firstMatch(seg, /<a[^>]*href=["'](\/novel\/\d+\/\d+\/?)["']/);
    if (!href) continue;
    const name = stripTags(firstMatch(seg, /<h3>[\s\S]{0,120}?>([\s\S]*?)<\/a>/));
    const id = href;
    if (!name || seen[id]) continue;
    seen[id] = 1;
    const pic = firstMatch(seg, /<img[^>]*src=["']([^"']+)["']/);
    const other = firstMatch(seg, /class=["']book_other["'][^>]*>([\s\S]{0,200}?)<\/dd>/);
    const author = firstMatch(other, /^([\s\S]{0,80}?)<span>/);
    const status = firstMatch(other, /<span>([\s\S]{0,40}?)<\/span>/);
    const des = firstMatch(seg, /class=["']book_des["'][^>]*>([\s\S]{0,600}?)<\/dd>/);
    list.push({
      vod_id: href,
      vod_name: name,
      vod_pic: resolveUrl(root, pic),
      type_name: typeName || '',
      vod_remarks: stripTags(status),
      vod_actor: stripTags(author),
      vod_content: stripTags(des),
      vod_year: '',
      style: STYLE_RECT,
    });
  }
  if (list.length) return list;
  return parsePcRows(html, typeName, root);
}

/* PC 站列表（表格型，无封面）：
 * <div class="shulist"><ul>
 *   <li class="one">1</li><li class="two">[玄幻魔法]</li>
 *   <li class="three"><a href="/novel/334/334044/">鸿蒙霸体诀</a>
 *       <span class="gray"><a href="/novel/334/334044/4540.html" title="第3887章 …">…</a></span></li>
 *   <li class="four"><a href="/author/…">鱼初见</a></li>
 *   <li class="six">2026-11-29 15:00:50</li>
 * </ul></div>
 */
function parsePcRows(html, typeName, root) {
  const list = [];
  const seen = {};
  if (!html) return list;
  const blocks = html.match(/<ul>([\s\S]*?)<\/ul>/g) || [];
  for (let i = 0; i < blocks.length; i++) {
    const seg = blocks[i];
    const hit = seg.match(/<li class=["']three["']>([\s\S]*?)<\/li>/);
    if (!hit) continue;
    const inner = hit[1];
    const href = firstMatch(inner, /<a[^>]*href=["'](\/novel\/\d+\/\d+\/?)["']/);
    if (!href || seen[href]) continue;
    const name = stripTags(firstMatch(inner, /<a[^>]*href=["']\/novel\/\d+\/\d+\/?["'][^>]*>([\s\S]*?)<\/a>/));
    if (!name) continue;
    seen[href] = 1;
    const author = stripTags(firstMatch(seg, /<li class=["']four["']>([\s\S]*?)<\/li>/));
    const update = stripTags(firstMatch(seg, /<li class=["']six["']>([\s\S]*?)<\/li>/));
    const latest = stripTags(firstMatch(inner, /<span class=["']gray["']>[\s\S]*?title=["']([\s\S]*?)["']/));
    list.push({
      vod_id: href,
      vod_name: name,
      vod_pic: '',
      type_name: typeName || '',
      vod_remarks: latest || '',
      vod_actor: author,
      vod_content: '',
      vod_year: update.slice(0, 10),
      style: STYLE_RECT,
    });
  }
  return list;
}

// 列表尾页：(1/1139) / <a href="/list/xuanhuan/1139.html">尾页</a>
function parseTotalPages(html, tid) {
  if (!html) return 0;
  const m = String(html).match(new RegExp('/list/' + tid + '/(\\d+)\\.html[^>]*>[^<]*尾页'));
  if (m) return Number.parseInt(m[1], 10);
  const m2 = String(html).match(new RegExp('\\((\\d+)\\s*/\\s*(\\d+)\\)'));
  if (m2) return Number.parseInt(m2[2], 10);
  return 0;
}

// 详情元信息：og:novel:* + #bookintro
function parseMeta(html, base) {
  const meta = {};
  if (!html) return meta;
  const root = base || HOST_FULL;
  meta.name = stripTags(firstMatch(html, /og:novel:book_name["']\s*content=["']([\s\S]{0,120}?)["']/));
  meta.author = stripTags(firstMatch(html, /og:novel:author["']\s*content=["']([\s\S]{0,80}?)["']/));
  meta.category = stripTags(firstMatch(html, /og:novel:category["']\s*content=["']([\s\S]{0,60}?)["']/));
  meta.status = stripTags(firstMatch(html, /og:novel:status["']\s*content=["']([\s\S]{0,40}?)["']/));
  meta.update = stripTags(firstMatch(html, /og:novel:update_time["']\s*content=["']([\s\S]{0,40}?)["']/));
  meta.pic = resolveUrl(root, firstMatch(html, /og:image["']\s*content=["']([\s\S]{0,300}?)["']/));
  meta.latest = stripTags(firstMatch(html, /og:novel:latest_chapter_name["']\s*content=["']([\s\S]{0,120}?)["']/));
  meta.desc = stripTags(firstMatch(html, /id=["']bookintro["'][^>]*>([\s\S]{0,6000}?)<\/div>/) || firstMatch(html, /og:description["']\s*content=["']([\s\S]{0,3000}?)["']/));
  if (!meta.name) meta.name = stripTags(firstMatch(html, /<h1>([\s\S]{0,120}?)<\/h1>/));
  return meta;
}

/* 目录：手机站 ul.bl-chapter-list，PC 站 div#readerlists>ul；
 * 都必须跳过「最新章节」块与站外推荐块 */
function parseToc(html, base) {
  const out = [];
  const seen = {};
  if (!html) return out;
  const root = base || HOST_FULL;
  let seg = '';
  // 移动站有两个 ul.bl-chapter-list：前面是「最新章节」块，后面才是目录块
  const tocIdx = html.indexOf('id="chapters"') >= 0 ? html.indexOf('id="chapters"') : html.indexOf("id='chapters'");
  const mobileBlocks = html.match(/<ul class=["']bl-chapter-list["']>([\s\S]*?)<\/ul>/g) || [];
  if (tocIdx >= 0) {
    const after = html.slice(tocIdx);
    const m2 = after.match(/<ul class=["']bl-chapter-list["']>([\s\S]*?)<\/ul>/);
    if (m2) seg = m2[1];
  }
  if (!seg && mobileBlocks.length) {
    seg = mobileBlocks[mobileBlocks.length - 1]; // 最后一个才是目录
  }
  if (!seg) {
    // PC 站：<div id="readerlists"><ul>…<li><a>…</a></li></ul></div>
    // 里面还有嵌套 div，不能用 <div …>…</div> 直接截取，改用 ul 边界
    const idx = html.indexOf('id="readerlists"') >= 0 ? html.indexOf('id="readerlists"') : html.indexOf("id='readerlists'");
    if (idx >= 0) {
      const ulStart = html.indexOf('<ul>', idx);
      const ulEnd = ulStart >= 0 ? html.indexOf('</ul>', ulStart) : -1;
      if (ulStart >= 0 && ulEnd > ulStart) seg = html.slice(ulStart, ulEnd);
    }
  }
  if (!seg) {
    const fallback = html.match(/bl-fk bl-toc[\s\S]*$/);
    if (fallback) seg = fallback[0];
  }
  if (!seg) return out;
  const re = /<a[^>]*href=["']([^"']*\/novel\/\d+\/\d+\/(\d+)\.html)["'][^>]*>([\s\S]*?)<\/a>/g;
  let a;
  while ((a = re.exec(seg)) !== null) {
    const url = resolveUrl(root, a[1]);
    if (!url || seen[url]) continue;
    seen[url] = 1;
    const name = stripTags(a[3]) || '第' + a[2] + '章';
    out.push({ name: name, url: url });
  }
  return out;
}

/* 最新章节（用于跳到最新章）：
 * 手机站 <div class="bl-last"><ul class="bl-chapter-list">…</ul></div>
 * PC 站  <div id="newlist"><ul><li><a href="…/5838.html">第5837章</a></li>…</ul></div>
 */
function parseLatestChapter(html, base) {
  if (!html) return null;
  const root = base || HOST_FULL;
  const scopes = [];
  const i = html.indexOf('id="newlist"');
  if (i >= 0) scopes.push(html.slice(i, i + 4000));
  const j = html.indexOf('bl-last');
  if (j >= 0) scopes.push(html.slice(j, j + 4000));
  for (let s = 0; s < scopes.length; s++) {
    const m = scopes[s].match(/<a[^>]*href=["']([^"']*\/novel\/\d+\/\d+\/\d+\.html)["'][^>]*>([\s\S]*?)<\/a>/);
    if (!m) continue;
    const url = resolveUrl(root, m[1]);
    if (!url) continue;
    const name = stripTags(m[2]) || '最新章节';
    return { name: name, url: url };
  }
  return null;
}

// 目录翻页：手机站 select.toc-pager-select，PC 站 div.pages.toc-pager>select
function parseTocPages(html) {
  const out = [];
  const seen = {};
  if (!html) return out;
  const sel = html.match(/<select[^>]*toc-pager-select[^>]*>([\s\S]*?)<\/select>/);
  const scope = sel ? sel[1] : html;
  const re = /<option[^>]*value=["'](\/novel\/\d+\/\d+(?:_\d+)?\/?)["'][^>]*>/g;
  let m;
  while ((m = re.exec(scope)) !== null) {
    if (seen[m[1]]) continue;
    seen[m[1]] = 1;
    out.push(m[1]);
  }
  return out;
}

function novelResult(title, content, msg) {
  if (!content) {
    return JSON.stringify({ parse: 0, url: '', msg: msg || '正文获取失败' });
  }
  const payload = { title: title || '正文', content: content };
  const out = { parse: 0, url: 'novel://' + JSON.stringify(payload) };
  out.header = { 'User-Agent': UA };
  out.Header = { 'User-Agent': UA };
  return JSON.stringify(out);
}

// 章内分页路径：/novel/{a}/{b}/{章}
function chapterPathOf(raw) {
  const s = String(raw == null ? '' : raw).trim().replace(/^novel:\/\//i, '');
  const m = s.match(/(\/novel\/\d+\/\d+\/\d+)/);
  return m ? m[1] : '';
}

// 章内分页 URL：/novel/{a}/{b}/{章}/{页}.html
function chapterUrlOf(raw) {
  const path = chapterPathOf(raw);
  if (!path) return '';
  const s = String(raw == null ? '' : raw).trim();
  const host = s.indexOf('http') === 0 ? originOf(s) : HOST_FULL;
  return host + path;
}

// 取一页正文，返回 { title, text }（手机站 #YiJianZhan，PC 站 #content）
function parseChapter(html) {
  const body = {};
  if (!html) return body;
  let title = stripTags(firstMatch(html, /class=["']nr_title["'][^>]*>([\s\S]{0,200}?)<\/div>/));
  if (!title) title = stripTags(firstMatch(html, /<h1[^>]*>([\s\S]{0,200}?)<\/h1>/));
  body.title = title.replace(/[（(]\s*\d+\s*\/\s*\d+\s*[)）]\s*$/g, '').trim();
  let frag = firstMatch(html, /id=["']YiJianZhan["'][^>]*>([\s\S]*?)<\/div>/);
  if (!frag) frag = firstMatch(html, /id=["']content["'][^>]*>([\s\S]*?)<\/div>/);
  body.text = frag ? toParagraphs(frag).join('\n') : '';
  return body;
}

function safeText(t) {
  return String(t == null ? '' : t).replace(new RegExp('[\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f]', 'g'), '');
}

/* -------------------------------- 数据获取 -------------------------------- */

/* 目录：第一页就带全部目录页清单，
 * 实测该站对并发请求限流，因此目录页串行抓 + 间隔。 */
/* 目录：
 *  - 详情页自带第 1 页目录（200 章）→ **立刻返回**，用户等的是"打开"，不是"目录全量"
 *  - 其余目录页后台并发抓进缓存；下次打开时缓存命中，零网络拿到完整目录
 *  - 缓存里的目录页也会被并进返回列表（保持章节连续，无空洞）
 */
function loadDetailChapters(detailPath, seed) {
  const chapters = [];
  const seen = {};
  const pages = [];
  if (!seed || !seed.html) return { chapters: chapters, pages: pages };
  const base = seed.base;
  const alt = base === HOST_FULL ? HOST_FAST : HOST_FULL;
  const add = function (cs) {
    for (let i = 0; i < cs.length; i++) {
      if (seen[cs[i].url]) continue;
      seen[cs[i].url] = 1;
      chapters.push(cs[i]);
    }
  };
  // 第 1 页（详情页自带）
  add(parseToc(seed.html, base));
  // 全部目录页清单
  const opts = parseTocPages(seed.html);
  for (let i = 0; i < opts.length; i++) {
    const op = opts[i].charAt(0) === '/' ? opts[i] : '/' + opts[i];
    if (op === detailPath) continue;
    if (pages.indexOf(op) < 0) pages.push(op);
    // 已经在缓存里的目录页：直接并入（零网络）
    const cached = cacheGet(base + op) || cacheGet(alt + op);
    if (cached) add(parseToc(cached, base));
  }
  return { chapters: chapters, pages: pages };
}

/* 并发跑一批任务（上限并发数），失败忽略 */
async function runPool(jobs, limit) {
  if (!jobs || !jobs.length) return;
  let idx = 0;
  const worker = async function () {
    while (idx < jobs.length) {
      const i = idx++;
      try {
        await jobs[i]();
      } catch (e) {
        // 忽略单个失败
      }
    }
  };
  const n = Math.max(1, Math.min(limit || 1, jobs.length));
  const ws = [];
  for (let i = 0; i < n; i++) ws.push(worker());
  await Promise.all(ws);
}

/* 后台把剩下的目录页并发抓进缓存（不阻塞本次返回）。
 * App 侧 Global.callAndRelease 会检查 destroyed，JS 上下文销毁后回调被丢弃，安全。 */
function prefetchCatalog(seed, pages) {
  if (!seed || !pages || !pages.length) return;
  const base = seed.base;
  const alt = base === HOST_FULL ? HOST_FAST : HOST_FULL;
  const list = pages.slice(0, MAX_CATALOG_PAGES);
  const jobs = list.map(function (p) {
    return function () {
      return tryHostOnce(base, p, CATALOG_TIMEOUT).then(function (r) {
        if (r && r.html) return r;
        return tryHostOnce(alt, p, CATALOG_TIMEOUT);
      });
    };
  });
  const p = runPool(jobs, CATALOG_CONCURRENCY);
  if (p && typeof p.catch === 'function') {
    p.catch(function () {});
  }
}

/* 预取下一章：章节 URL 连号（/novel/a/b/N.html），下一章就是 N+1
 * 长章还会分页（/novel/a/b/N/2.html），递归把整章都预取掉：
 * 用户翻页时缓存已命中 → 切换瞬时完成（实测 0.00s） */
function prefetchChapter(path, host) {
  try {
    const m = String(path || '').match(/(\/novel\/\d+\/\d+\/)(\d+)$/);
    if (!m) return;
    const next = m[1] + (Number.parseInt(m[2], 10) + 1);
    prefetchChapterPages(next, host || HOST_FULL, 1, 0);
  } catch (e) {
    // 忽略
  }
}

function prefetchChapterPages(chapterPath, host, page, depth) {
  if (depth > 5) return; // 长章最多预取 5 页
  const url = page === 1 ? chapterPath + '.html' : chapterPath + '/' + page + '.html';
  const p = tryHostOnce(host, url, CHAPTER_TIMEOUT).then(function (r) {
    if (!r || !r.html) return;
    const nextHint = chapterPath + '/' + (page + 1) + '.html';
    if (r.html.indexOf(nextHint) >= 0) {
      // 这一章还有下一页，继续往后预取
      prefetchChapterPages(chapterPath, host, page + 1, depth + 1);
    }
  });
  if (p && typeof p.catch === 'function') p.catch(function () {});
}

/* -------------------------------- 路由 -------------------------------- */

function init(cfg) {
  try {
    const c = cfg || {};
    if (c.skey) cacheClear();
  } catch (e) {
    // 忽略
  }
  return true;
}

// 首页：只给分类（不要推荐页）
async function home() {
  try {
    return JSON.stringify({
      class: CLASSES,
      filters: {},
    });
  } catch (e) {
    return JSON.stringify({ class: CLASSES, filters: {} });
  }
}

async function homeVod() {
  return JSON.stringify({ list: [] });
}

/* tid 兼容三种形态：slug / 中文分类名 / 序号 */
function resolveTypeId(tid) {
  const s = String(tid == null ? '' : tid).trim();
  if (!s) return '';
  for (let i = 0; i < CLASSES.length; i++) {
    if (CLASSES[i].type_id === s) return CLASSES[i].type_id;
  }
  const norm = s.replace(/[\s　]/g, '');
  for (let i = 0; i < CLASSES.length; i++) {
    if (CLASSES[i].type_name.replace(/[\s　]/g, '') === norm) return CLASSES[i].type_id;
  }
  const n = Number.parseInt(s, 10);
  if (Number.isFinite(n) && n >= 1 && n <= CLASSES.length) return CLASSES[n - 1].type_id;
  const slug = s.replace(/[^a-z0-9_]/gi, '').toLowerCase();
  return slug;
}

function nameOfType(slug) {
  for (let i = 0; i < CLASSES.length; i++) {
    if (CLASSES[i].type_id === slug) return CLASSES[i].type_name;
  }
  return '';
}

// 取不到数据时给一条可见的诊断卡片（App 里不会再是一片空白）
function diagList(reason) {
  return [
    {
      vod_id: '/novel/0/0/',
      vod_name: '书包网：暂时取不到数据',
      vod_pic: '',
      type_name: '诊断',
      vod_remarks: '点开查看',
      vod_actor: '',
      vod_content: reason || '请求失败（站点限流或网络不通），请稍后再试。',
      vod_year: '',
      style: STYLE_RECT,
      vod_play_from: FLAG_FROM,
      vod_play_url: '',
    },
  ];
}

// 跨页去重记忆：站点自身会让同一本书同时出现在相邻两页，这里记住上一页的书号
const pageSeen = {};

function dedupeAcrossPages(slug, page, list) {
  const key = slug || '';
  if (!key || !list.length) return list;
  const prev = pageSeen[key];
  if (page <= 1 || !prev || prev.page !== page - 1) {
    // 首页或跳页：只记录书号，供下一页比对
    const ids0 = {};
    for (let i = 0; i < list.length; i++) ids0[list[i].vod_id] = 1;
    pageSeen[key] = { page: page, ids: ids0 };
    return list;
  }
  const out = [];
  for (let i = 0; i < list.length; i++) {
    if (prev.ids[list[i].vod_id]) continue;
    out.push(list[i]);
  }
  if (!out.length) return list; // 整页都与上一页重复时保留原样，避免空页
  const ids = {};
  for (let i = 0; i < out.length; i++) ids[out[i].vod_id] = 1;
  pageSeen[key] = { page: page, ids: ids };
  return out;
}

async function category(tid, pg) {
  const page = pageOf(pg);
  try {
    const slug = resolveTypeId(tid);
    const typeName = nameOfType(slug);
    const path = '/list/' + slug + (page > 1 ? '/' + page + '.html' : '');
    log('category tid=' + tid + ' slug=' + slug + ' path=' + path);
    if (!slug) {
      return JSON.stringify({
        page: page,
        pagecount: 1,
        limit: PAGE_SIZE,
        total: 1,
        list: diagList('未知分类：' + tid),
      });
    }
    const got = await fetchPage(path);
    if (!got || !got.html) {
      return JSON.stringify({
        page: page,
        pagecount: 1,
        limit: PAGE_SIZE,
        total: 1,
        list: diagList('请求 ' + path + ' 失败：两个域名都超时或返回空。'),
      });
    }
    const raw = parseCards(got.html, typeName, got.base);
    if (!raw.length) {
      return JSON.stringify({
        page: page,
        pagecount: 1,
        limit: PAGE_SIZE,
        total: 1,
        list: diagList('已拿到页面但没解析到书籍（站点结构可能已改）：' + path),
      });
    }
    const list = dedupeAcrossPages(slug, page, raw);
    const totalPages = parseTotalPages(got.html, slug) || page + 1;
    return JSON.stringify({
      page: page,
      pagecount: Math.max(totalPages, page),
      limit: PAGE_SIZE,
      total: list.length,
      list: list,
    });
  } catch (e) {
    return JSON.stringify({
      page: page,
      pagecount: 1,
      limit: PAGE_SIZE,
      total: 1,
      list: diagList('分类解析异常：' + (e && e.message ? e.message : e)),
    });
  }
}

function idOfType(name) {
  for (let i = 0; i < CLASSES.length; i++) {
    if (CLASSES[i].type_name === name) return CLASSES[i].type_id;
  }
  return '';
}

async function detail(id) {
  try {
    let raw = id;
    if (Array.isArray(raw)) raw = raw.length ? raw[0] : '';
    raw = String(raw == null ? '' : raw).trim();
    const path = /^https?:\/\//i.test(raw) ? pathWithQuery(raw) : raw;
    if (!/^\/novel\/\d+\/\d+\/?$/.test(path)) {
      return JSON.stringify({ list: [] });
    }
    if (path === '/novel/0/0/') {
      return JSON.stringify({
        list: [
          {
            vod_id: path,
            vod_name: '书包网：暂时取不到数据',
            vod_pic: '',
            type_name: '诊断',
            vod_remarks: '',
            vod_content: '这是诊断占位条目。站点限流较严，请稍后重试；也可在 App 内切换网络。',
            vod_play_from: FLAG_FROM,
            vod_play_url: '',
          },
        ],
      });
    }
    const got = await fetchPageFast(path, PAGE_ROUNDS);
    if (!got || !got.html) return JSON.stringify({ list: [] });
    const meta = parseMeta(got.html, got.base);
    // PC 站详情页的简介经常在 og:description 里是空的，另一域名多半已在缓存，免费补一次
    if (!meta.desc || !meta.pic || !meta.name) {
      const altBase = got.base === HOST_FULL ? HOST_FAST : HOST_FULL;
      const altHtml = cacheGet(altBase + (path.charAt(0) === '/' ? path : '/' + path));
      if (altHtml) {
        const altMeta = parseMeta(altHtml, altBase);
        if (!meta.name && altMeta.name) meta.name = altMeta.name;
        if (!meta.pic && altMeta.pic) meta.pic = altMeta.pic;
        if (!meta.desc && altMeta.desc) meta.desc = altMeta.desc;
      }
    }
    // 目录：详情页自带第 1 页（200 章）→ 立刻返回；其余页后台并发补货
    const toc = loadDetailChapters(path, got);
    const chapters = toc.chapters;
    prefetchCatalog(got, toc.pages);
    const latest = parseLatestChapter(got.html, got.base);
    const eps = [];
    const seen = {};
    for (let i = 0; i < chapters.length; i++) {
      const c = chapters[i];
      // 用绝对章节 URL 作集 id，客户端跨设备也能播/读
      if (seen[c.url]) continue;
      seen[c.url] = 1;
      eps.push(safeText(c.name) + '$' + c.url);
    }
    // 大书的目录第 1 页只到 200 章，把最新章节挂到最后，保证能读到最新
    if (latest && latest.url && !seen[latest.url]) {
      eps.push('最新：' + safeText(latest.name) + '$' + latest.url);
    }
    const typeId = idOfType(meta.category);
    // 后台预取第一章：用户点开第一集时通常已经就绪
    if (eps.length) {
      const first = eps[0].split('$')[1] || '';
      const m = first.match(/(\/novel\/\d+\/\d+\/\d+)/);
      if (m) {
        const host = first.indexOf('http') === 0 ? originOf(first) : got.base;
        prefetchChapterPages(m[1], host, 1, 0);
      }
    }
    const vod = {
      vod_id: path,
      vod_name: meta.name || '未知书名',
      vod_pic: meta.pic,
      type_id: typeId,
      type_name: meta.category || '',
      vod_actor: meta.author || '',
      vod_remarks: meta.status || '',
      vod_year: (meta.update || '').slice(0, 10),
      vod_content: meta.desc || '',
      vod_play_from: FLAG_FROM,
      vod_play_url: eps.length ? eps.join('#') : '',
      style: STYLE_RECT,
      vod_en: chapters.length ? String(chapters.length) + '章' : '',
    };
    return JSON.stringify({ list: [vod] });
  } catch (e) {
    return JSON.stringify({ list: [] });
  }
}

async function play(flag, id) {
  try {
    const path = chapterPathOf(id);
    if (!path) return novelResult('', '', '章节地址格式不正确');
    const raw = String(id == null ? '' : id).trim();
    const prefer = raw.indexOf('http') === 0 ? originOf(raw) : HOST_FULL;
    const parts = [];
    let title = '';
    const fileOf = function (pg) {
      return pg === 1 ? path + '.html' : path + '/' + pg + '.html';
    };
    // 页面里是站内相对地址，用相对路径判断下一页
    const hasNext = function (html, pg) {
      return html.indexOf(path + '/' + (pg + 1) + '.html') >= 0;
    };
    let pg = 1;
    const started = Date.now();
    while (pg <= MAX_CHAPTER_PAGES) {
      const got = await fetchChapter(fileOf(pg), prefer);
      if (!got || !got.html) {
        if (pg === 1) return novelResult('', '', '章节页获取失败');
        break;
      }
      const one = parseChapter(got.html);
      if (one.text) parts.push(one.text);
      if (pg === 1) title = one.title;
      if (!hasNext(got.html, pg)) break;
      // 单章总预算：超时就返回已取到的部分（宁可少几页，也别让阅读器一直转圈）
      if (Date.now() - started > PLAY_BUDGET) {
        log('play budget reached at page ' + pg);
        break;
      }
      // 长章：后面两页并发取（多取的那页若不存在就丢弃，省一轮往返）
      const p2 = fetchChapter(fileOf(pg + 1), prefer);
      const p3 = fetchChapter(fileOf(pg + 2), prefer);
      const g2 = await p2;
      if (!g2 || !g2.html) break;
      const t2 = parseChapter(g2.html);
      if (t2.text) parts.push(t2.text);
      pg++;
      if (!hasNext(g2.html, pg)) break;
      const g3 = await p3;
      if (!g3 || !g3.html) break;
      const t3 = parseChapter(g3.html);
      if (t3.text) parts.push(t3.text);
      pg++;
      if (!hasNext(g3.html, pg)) break;
    }
    const content = parts.join('\n');
    if (!content) return novelResult('', '', '正文为空或站点已下架');
    // 后台预取下一章：用户翻页时缓存已命中，切换瞬时完成
    prefetchChapter(path, prefer);
    return novelResult(title || '正文', content);
  } catch (e) {
    return novelResult('', '', '章节解析异常');
  }
}

async function search(wd, quick, pg) {
  const page = pageOf(pg);
  const keyword = String(wd == null ? '' : wd).trim();
  if (!keyword) {
    return JSON.stringify({ page: page, pagecount: 1, limit: PAGE_SIZE, total: 0, list: [] });
  }
  let list = [];
  let fetched = false;
  try {
    // 站点搜索无分页：同一结果集按 page 切片
    const got = await fetchPage('/search/?s=' + encodeURIComponent(keyword));
    if (got && got.html) {
      fetched = true;
      list = parseCards(got.html, '', got.base);
    }
  } catch (e) {
    fetched = false;
  }
  if (!fetched) {
    // 请求本身失败：给诊断卡，避免 App 里表现为"搜索无结果"的假象
    return JSON.stringify({
      page: page,
      pagecount: 1,
      limit: PAGE_SIZE,
      total: 1,
      list: diagList('搜索请求失败（两个域名都超时）：' + keyword),
    });
  }
  const total = list.length;
  if (!total) {
    return JSON.stringify({
      page: page,
      pagecount: 1,
      limit: PAGE_SIZE,
      total: 0,
      list: [],
    });
  }
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const start = (page - 1) * PAGE_SIZE;
  const items = page <= pageCount ? list.slice(start, start + PAGE_SIZE) : [];
  return JSON.stringify({
    page: page,
    pagecount: pageCount,
    limit: PAGE_SIZE,
    total: total,
    list: items,
  });
}

/* --------------------------------- 导出 --------------------------------- */

export function __jsEvalReturn() {
  return { init, home, homeVod, category, detail, play, search };
}
