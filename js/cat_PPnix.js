/*
 * App 端 cat 源（QuickJS 契约）——PPnix
 * 由 /home/spider/py/PPnix.py 转换而来，生成时间 2026-11-30 14:52
 *
 * 站点：https://www.ppnix.com
 * 类型：影视（[视]）
 *
 * 分类与 URL 形态对齐 py 版；解析层为 MacCMS / 苹果CMS v10 家族通用多级回退实现，
 * 对同家族的 stui / myui / public-list 等模板都能吃。
 * 契约要点：六路由返回 JSON 字符串；无 Web API（URL/fetch/TextEncoder）；
 * play 带 format，播放头只给 User-Agent。
 */

/*
 * App 端 cat 源（QuickJS 契约）——MacCMS / 苹果CMS v10 家族通用内核 + 站点配置
 * 由 /home/spider/py/<同名>.py 转换而来（__SOURCE__）
 *
 * 站内 URL 形态差异全部收敛到下面的 SITE 配置；解析层按"多级回退"实现，
 * 对同家族不同模板（stui / myui / public-list / detail-page）都能吃。
 *
 * 契约要点：
 *  1) 引擎无 URL / fetch / TextEncoder：地址全部字符串拼接（纯 JS URL 工具）。
 *  2) 六个路由全部返回 JSON 字符串。
 *  3) play 返回 format（HLS/MP4），播放头只给 User-Agent，不给 Referer。
 *  4) 分类支持服务端分页与"整页拉回 + 本地分页"两种模式（SITE.paging）。
 *  5) 搜索页若为空模板，走"首页 + 各分类页"本地索引兜底（SITE.search_index）。
 */

const SITE = {
  "name": "PPnix",
  "hosts": [
    "https://www.ppnix.com",
    "https://ppnix.com"
  ],
  "play_host": "https://www.ppnix.com",
  "classes": [
    {
      "type_id": "movie",
      "type_name": "电影"
    },
    {
      "type_id": "tv",
      "type_name": "电视剧"
    }
  ],
  "urls": {
    "list": "/cn/{tid}/---{pg}-.html",
    "search": "/cn/search/{kw}--.html",
    "detail": "{id}"
  },
  "paging": "server",
  "play_data": "m3u8",
  "re": {
    "detail_href": "/cn/(?:movie|tv)/\\d+\\.html",
    "detail_id": "(/cn/(?:movie|tv)/\\d+\\.html)",
    "name": "alt=[\"']([^\"']{1,60})[\"']",
    "card_pic": "<img[^>]+src=[\"']([^\"']+)[\"']",
    "remarks": "<div class=[\"']countrie[\"'][^>]*>\\s*<span[^>]*>([^<]{1,20})</span>",
    "title": "<h1[^>]*class=[\"']product-title[\"'][^>]*>([\\s\\S]{0,200}?)</h1>",
    "pic": "class=[\"']product-header[\"'][\\s\\S]{0,300}?<img[^>]+src=[\"']([^\"']+)[\"']",
    "detail_remarks": "<h1[^>]*class=[\"']product-title[\"'][\\s\\S]{0,400}?</h1>",
    "desc": "(?:简介|内容简介)[:：]\\s*<span>([\\s\\S]{0,600}?)</span>"
  },
  "pg_offset": -1,
  "script_eps": "m3u8\\s*=\\s*(\\[[\\s\\S]*?\\])",
  "script_id": "infoid\\s*=\\s*(\\d+)",
  "ep_url_tpl": "{host}/info/m3u8/{id}/{ep}.m3u8",
  "ep_from": "PPnix"
};

const UA = 'Mozilla/5.0 (Linux; Android 13; SM-S9080) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const TIMEOUT = 25000;
const RETRY = 3;                 // 单域重试次数（影视站普遍抖，重试一次基本都能回来）
const PAGE_SIZE = 30;            // App 侧分页条数（本地分页时用）
const MIME_HLS = 'application/vnd.apple.mpegurl';
const INDEX_TTL = 300000;        // 页面缓存 5 分钟

let activeHost = SITE.hosts[0];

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
    if (seg === '..') { if (out.length) out.pop(); continue; }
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
  if (r.scheme) return decodeEntities(s);
  const b = splitUrl(base);
  const scheme = b.scheme || 'https';
  const host = r.host || b.host;
  if (!host) return s;
  let path = r.path || '';
  if (!r.host) {
    if (path === '' && (r.query || r.hash)) path = b.path || '/';
    else {
      if (path.charAt(0) !== '/') {
        const bp = b.path || '/';
        const cut = bp.lastIndexOf('/');
        path = (cut >= 0 ? bp.slice(0, cut + 1) : '/') + path;
      }
      path = normalizePath(path);
    }
  }
  return decodeEntities(scheme + '://' + host + path + (r.query || '') + (r.hash || ''));
}

function originOf(url) {
  const u = splitUrl(url);
  if (u.host) return (u.scheme || 'https') + '://' + u.host + '/';
  return activeHost + '/';
}

function pathWithQuery(url) {
  const u = splitUrl(url);
  if (!u.host) return String(url || '');
  return u.path + (u.query || '');
}

function decodeEntities(s) {
  var t = String(s == null ? '' : s);
  t = t.replace(new RegExp('&' + 'am' + 'p;', 'gi'), '&');
  t = t.replace(new RegExp('&' + 'lt;', 'gi'), '<');
  t = t.replace(new RegExp('&' + 'gt;', 'gi'), '>');
  t = t.replace(new RegExp('&' + 'quot;', 'gi'), '"');
  t = t.replace(new RegExp('&' + '#0?39;', 'g'), "'");
  t = t.replace(new RegExp('&' + 'apos;', 'gi'), "'");
  t = t.replace(new RegExp('&' + 'nbsp;', 'gi'), ' ');
  return t;
}

function stripTags(html) {
  var t = String(html == null ? '' : html)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[\t\r\n]+/g, ' ');
  // 多轮实体解码：站方常做 2~3 层转义（如 &amp;nbsp;）
  for (var i = 0; i < 3; i++) {
    var d = decodeEntities(t);
    if (d === t) break;
    t = d;
  }
  return t.replace(/\s{2,}/g, ' ').trim();
}

// 只认绝对地址 / 协议相对 / 站内绝对路径；data: 与裸文件名一律不要
function usableUrl(value) {
  const s = String(value == null ? '' : value).trim();
  if (!s) return false;
  if (/^data:/i.test(s)) return false;
  if (/^https?:\/\//i.test(s)) return true;
  if (/^\/\//.test(s)) return true;
  return s.charAt(0) === '/' && s.charAt(1) !== '/';
}

function pageOf(value) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

function enc(value) {
  return encodeURIComponent(String(value == null ? '' : value));
}

/* ------------------------------- 解码工具 ------------------------------- */

function percentDecode(text) {
  const t = String(text == null ? '' : text).replace(/\+/g, ' ');
  try { return decodeURIComponent(t); } catch (e) {}
  return t.replace(/%([0-9a-fA-F]{2})/g, function (m, hex) {
    return String.fromCharCode(parseInt(hex, 16));
  });
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function b64Decode(text) {
  const s = String(text == null ? '' : text).replace(/[^A-Za-z0-9+/=]/g, '');
  let out = '';
  let buf = 0;
  let bits = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charAt(i);
    if (c === '=') break;
    const v = B64_CHARS.indexOf(c);
    if (v < 0) continue;
    buf = (buf << 6) | v;
    bits += 6;
    if (bits >= 8) { bits -= 8; out += String.fromCharCode((buf >> bits) & 0xff); }
  }
  return out;
}

/* player_aaaa / player_data 之类：url 的三种常见编码 */
function decodePlayUrl(url, encrypt) {
  let out = String(url == null ? '' : url).replace(/\\\//g, '/');
  const mode = Number(encrypt) || 0;
  if (mode === 1) {
    let once = percentDecode(out);
    if (/%[0-9a-fA-F]{2}/.test(once)) once = percentDecode(once); // 双重编码
    return once;
  }
  if (mode === 2) {
    const raw = b64Decode(out);
    if (/%[0-9a-fA-F]{2}/.test(raw)) return percentDecode(raw);   // base64 + urlencode 套娃
    return raw;
  }
  return out;
}

/* ------------------------------- 请求层 ------------------------------- */

const pageCache = {};

function siteHeaders(url) {
  return {
    'User-Agent': UA,
    Referer: originOf(url),
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9',
  };
}

// 单次取页：宿主支持 _http 时走 OkHttp enqueue（异步、可并发）；
// 不支持时退回同步 req。老宿主/测试台都不会因此失效。
function httpGetOnce(url, timeout) {
  const ms = timeout || 10000;
  const H = siteHeaders(url);
  return new Promise(function (resolve) {
    let done = false;
    const finish = function (res) {
      if (done) return;
      done = true;
      resolve(res && typeof res === 'object' ? res : { code: '', headers: {}, content: '' });
    };
    try {
      if (typeof _http !== 'function') {
        finish(req(url, { method: 'GET', headers: H, timeout: ms }));
        return;
      }
      let timer = null;
      try {
        timer = setTimeout(function () { finish({ code: '', headers: {}, content: '' }); }, ms + 1500);
      } catch (e) { timer = null; }
      _http(url, {
        method: 'GET', headers: H, timeout: ms,
        complete: function (res) {
          try { if (timer) clearTimeout(timer); } catch (e2) {}
          finish(res);
        }
      });
    } catch (e) { finish({ code: '', headers: {}, content: '' }); }
  });
}

async function httpGet(url) {
  try {
    const res = await httpGetOnce(url, Math.min(TIMEOUT, 12000));
    if (res && typeof res.content === 'string' && res.content) return res.content;
  } catch (e) {}
  return '';
}

// 多入口竞速：谁先拿到"有效页面"就用谁。
// 有 _http 时是真并发（OkHttp enqueue），最坏等待 = 单次超时而不是各域名超时之和；
// 没有 _http 时退回串行，避免把等待时间翻倍。
function fetchRace(entries, timeout) {
  return new Promise(function (resolve) {
    let done = false;
    let pending = entries.length;
    const finish = function (html, host) {
      if (done) return;
      done = true;
      resolve({ html: html || '', host: host || '' });
    };
    if (!entries.length) { finish('', ''); return; }
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      httpGetOnce(entry.url, timeout).then(function (res) {
        const body = (res && typeof res.content === 'string') ? res.content : '';
        // 抖动/302 中转页/验证页：不是真页面就继续等另一个入口，绝不当成功
        if (!done && isValidPage(body)) finish(body, entry.host);
        pending--;
        if (!done && pending === 0) finish('', '');
      });
    }
  });
}


function httpGetSync(url) {                     // play 用：不落缓存，失败立刻换域名
  return httpGet(url);
}

// 页面有效性：站点抖动/302 中转页/验证页/错误页都会返回"看着像 HTML 但没用"的内容，
// 只看长度会把它们当成功（表现就是"列表有、播放页没线路和集数"），必须按站点特征校验。
function isValidPage(html) {
  const h = String(html || '');
  if (h.length < 500) return false;
  if (h.indexOf('product-title') >= 0) return true;                    // 详情页标题
  if (h.indexOf('product-excerpt') >= 0) return true;                  // 详情页元信息
  if (h.indexOf('m3u8') >= 0 && h.indexOf('infoid') >= 0) return true; // 剧集脚本
  if (h.indexOf('class="thumbnail"') >= 0) return true;                // 列表页卡片
  if (h.indexOf('lists-content') >= 0) return true;                    // 列表页容器
  if (h.length >= 3000 && !/404 Not Found|Access Denied|请开启\s*JavaScript|安全验证/i.test(h)) return true;
  return false;
}

async function getPage(pathOrUrl) {
  const isFull = /^https?:\/\//i.test(pathOrUrl);
  const rel = pathOrUrl.charAt(0) === '/' ? pathOrUrl : '/' + pathOrUrl;   // 路径必须以 / 开头
  let url = isFull ? pathOrUrl : activeHost + rel;
  if (isFull) {
    try {
      const resp = await req(url, { method: 'GET', headers: siteHeaders(url), timeout: Math.min(TIMEOUT, 12000) });
      return resp && typeof resp.content === 'string' ? resp.content : '';
    } catch (e) { return ''; }
  }
  const hit = pageCache[url];
  if (hit && Date.now() - hit.t < INDEX_TTL) return hit.html;
  // 主域名 + 镜像一起打，谁先回用谁（最坏等待 = 单次超时，不再是各域名超时相加）
  const entries = [];
  for (let i = 0; i < SITE.hosts.length; i++) entries.push({ host: SITE.hosts[i], url: SITE.hosts[i] + rel });
  let html = '';
  let host = '';
  // 2 轮竞速 = 最多 4 次机会（主域名+镜像 x 2 轮），并用总时限封顶：
  // App 调用 detail 的超时通常 20~30s，绝不能让它先放弃。
  const deadline = Date.now() + 22000;
  for (let r = 0; r < 2 && !html; r++) {
    if (Date.now() >= deadline) break;
    const got = await fetchRace(entries, 10000);
    if (got && got.html) { html = got.html; host = got.host; }
  }
  if (html) {
    activeHost = host || activeHost;
    url = activeHost + rel;
    pageCache[url] = { t: Date.now(), html: html };
  }
  return html;
}


/* ------------------------------- 解析层 ------------------------------- */

// 列表卡片：先从全页找详情链接，再回溯拿到完整 <a> 标签，标题/封面/备注都在前后窗口里挑
function parseVods(html) {
  const out = [];
  const seen = {};
  if (!html) return out;
  const hrefRe = new RegExp(SITE.re.detail_href, 'g');
  const idRe = new RegExp(SITE.re.detail_id);
  let m;
  while ((m = hrefRe.exec(html)) !== null) {
    const href = m[0];
    const idM = idRe.exec(href);
    if (!idM) continue;
    const id = idM[1];
    if (!id) continue;                       // 去重延后：页面脚本里的纯 id 不应占用卡片
    // 完整 <a ...> 标签（往前找 <a，往后找 >）
    const aStart = html.lastIndexOf('<a', m.index);
    const aEnd = html.indexOf('>', m.index);
    const tag = aStart >= 0 && aEnd > aStart ? html.slice(aStart, aEnd + 1) : '';
    if (SITE.re.list_skip) {   // 热词/推荐位之类混进来的链接直接跳过
      const skipRe = new RegExp(SITE.re.list_skip);
      const guard = html.substr(Math.max(0, aStart - 260), 260) + tag;
      if (skipRe.test(guard)) continue;
    }
    // 卡片块：默认取 <a ...> ... </a> 内部；站点可用 card_marker 指定自定义切块标记
    const closeA = html.indexOf('</a>', aEnd);
    const inner = aEnd > 0 ? html.slice(aEnd + 1, closeA > 0 ? closeA : aEnd + 400) : '';
    let block = inner;
    if (SITE.re.card_marker) {
      const mk = String(SITE.re.card_marker);
      const st = html.lastIndexOf(mk, m.index);
      if (st >= 0) {
        const nx = html.indexOf(mk, m.index + 1);
        block = html.slice(st, nx > 0 ? nx : Math.min(html.length, m.index + 5000));
      }
    }
    // 名称：显式规则 -> title 属性 -> 卡片内 alt -> 离链接最近的 alt -> 卡片文本
    let name = '';
    if (SITE.re.name) {
      const nm = (block || inner).match(SITE.re.name) || inner.match(SITE.re.name);
      if (nm && nm[1]) name = cleanTitle(nm[1]);
    }
    if (!name) {
      const t = tag.match(/title=["']([^"']+)["']/);
      if (t) name = cleanTitle(t[1]);
    }
    if (!name) {
      const ia = inner.match(/alt=["']([^"']{1,60})["']/);
      if (ia) name = cleanTitle(ia[1]);
    }
    if (!name) {
      const winStart = Math.max(0, m.index - 1200);
      const winEnd = Math.min(html.length, m.index + 1200);
      const winHtml = html.slice(winStart, winEnd);
      const altRe = /alt=["']([^"']{1,60})["']/g;
      let am, bestAlt = null;
      while ((am = altRe.exec(winHtml)) !== null) {
        const d = Math.abs((winStart + am.index) - m.index);
        if (!bestAlt || d < bestAlt.d) bestAlt = { d: d, v: am[1] };
      }
      if (bestAlt) name = cleanTitle(bestAlt.v);
    }
    if (!name && inner) {
      const im = stripTags(inner).match(/([\u4e00-\u9fa5A-Za-z0-9][^\n\r]{1,60})/);
      if (im) name = cleanTitle(im[1]);
    }
    if (!name) continue;
    if (seen[id]) continue;                  // 同一影片只保留第一条有效卡片
    seen[id] = true;
    // 封面：向后/向前窗口里按优先级挑
    const winBack = html.substr(Math.max(0, aStart - 700), 700 + Math.max(0, aEnd - aStart + 1));
    const winAhead = html.substr(aEnd, 1300);
    const win = winBack + winAhead + tag;
    // 封面：先看 <a> 自身属性；再取「离本链接最近」的 <img>（否则会串到上一张卡的封面）
    let pic = '';
    if (SITE.re.card_pic) {
      const cp = (block || inner).match(SITE.re.card_pic) || inner.match(SITE.re.card_pic);
      if (cp && cp[1] && usableUrl(cp[1])) pic = decodeEntities(resolveUrl(activeHost + '/', cp[1]));
    }
    const tagCands = [
      tag.match(/data-original=["']([^"']+)["']/),
      tag.match(/data-src=["']([^"']+)["']/),
      tag.match(/data-background=["']([^"']+)["']/),
      tag.match(/style=["'][^"']*url\(\s*['"]?([^'")\s]+)/i),
      tag.match(/src=["']([^"']+)["']/)
    ];
    if (!pic) for (let ci = 0; ci < tagCands.length; ci++) {
      if (tagCands[ci] && usableUrl(tagCands[ci][1])) { pic = decodeEntities(resolveUrl(activeHost + '/', tagCands[ci][1])); break; }
    }
    if (!pic) {
      const winStart = Math.max(0, m.index - 1600);
      const winEnd = Math.min(html.length, m.index + 1600);
      const winHtml = html.slice(winStart, winEnd);
      const imgRe = /<img\b[^>]*>/gi;
      let im, best = null;
      while ((im = imgRe.exec(winHtml)) !== null) {
        const it = im[0];
        const c = it.match(/data-original=["']([^"']+)["']/) || it.match(/data-src=["']([^"']+)["']/) ||
                  it.match(/data-background=["']([^"']+)["']/) || it.match(/style=["'][^"']*url\(\s*['"]?([^'")\s]+)/i) ||
                  it.match(/src=["']([^"']+)["']/);
        if (!c || !c[1] || !usableUrl(c[1])) continue;
        const dist = Math.abs((winStart + im.index) - m.index);
        if (!best || dist < best.dist) best = { dist: dist, url: c[1] };
      }
      if (best) pic = decodeEntities(resolveUrl(activeHost + '/', best.url));
    }
    // 备注：显式规则 -> 卡片内常见类名 -> 窗口内常见类名
    let remark = '';
    if (SITE.re.remarks) {
      const r2 = (block || inner).match(SITE.re.remarks) || inner.match(SITE.re.remarks);
      if (r2 && r2[1]) remark = stripTags(r2[1]).trim();
    }
    if (!remark) {
      const rm = inner.match(/<span[^>]+class=["'][^"']*(?:pic-text|remarks|note|prb)[^"']*["'][^>]*>([^<]{1,20})</);
      if (rm) remark = stripTags(rm[1]).trim();
    }
    if (!remark) {
      const rm2 = win.match(/<span[^>]+class=["'][^"']*(?:pic-text|remarks|note|prb)[^"']*["'][^>]*>([^<]{1,20})</);
      if (rm2) remark = stripTags(rm2[1]).trim();
    }
    out.push({ vod_id: id, vod_name: name, vod_pic: pic, vod_remarks: remark });
  }
  return out;
}

function parseClasses(html) {
  const out = [];
  const seen = {};
  if (!html) return [];
  const re = new RegExp(SITE.re.nav, 'g');
  let m;
  while ((m = re.exec(html)) !== null) {
    const id = m[1];
    const label = stripTags(m[2] || '');
    if (!id || !label || label.length > 10 || seen[id]) continue;
    seen[id] = true;
    out.push({ type_id: id, type_name: label });
  }
  return out;
}

// 线路 + 剧集：取所有集链接，按 sid 分组、按 nid 排序（兼容 /sid/N/nid/N 与 N-sid-nid 两种形态）
function cleanTitle(s) {
  let t = String(stripTags(s == null ? '' : s));
  t = t.replace(/[\s　|｜\-—_、,，]+$/g, '');
  t = t.replace(/(免费在线观看全集|在线免费观看|免费观看全集|完整版免费在线观看|完整版在线观看|高清在线观看|免费观看|在线观看|高清在线|免费看高清|免费看|完整版)$/g, '');
  t = t.replace(/[\s　|｜\-—_、,，]+$/g, '');
  return t;
}

function isGenericLabel(name) {
  const s2 = String(name == null ? '' : name).replace(/[\s\u3000▶►▷◀·•◆■□○●\-—_|]+/g, '');
  return /^(立即播放|播放|观看|正片|预告|简介|免费观看|点击播放|在线播放|观看全集|高清在线|蓝光在线)$/.test(s2);
}

// 站点把剧集表写在页面脚本里（如 m3u8=['1','2',...]），按 URL 模板拼直链
// 线路排序：按关键词优先级（默认 蓝光 → vip → 其余），同组保持原顺序
function orderLines(fromArr, urlArr) {
  const keys = SITE.line_order || ['蓝光', 'vip'];
  if (!keys || !keys.length) return { from: fromArr, url: urlArr };
  const pri = function (name) {
    const t = String(name == null ? '' : name).toLowerCase();
    for (let i = 0; i < keys.length; i++) {
      const k = String(keys[i]).toLowerCase();
      if (k && t.indexOf(k) >= 0) return i;
    }
    return keys.length;
  };
  const idx = [];
  for (let i = 0; i < urlArr.length; i++) idx.push(i);
  idx.sort(function (a, b) { return pri(fromArr[a]) - pri(fromArr[b]) || a - b; });
  const f = [], u = [];
  for (let i = 0; i < idx.length; i++) { f.push(fromArr[idx[i]]); u.push(urlArr[idx[i]]); }
  return { from: f, url: u };
}

function parseScriptEps(html) {
  if (!SITE.script_eps) return null;
  let m = null;
  try { m = html.match(new RegExp(SITE.script_eps)); } catch (e) { m = null; }
  if (!m || !m[1]) return null;
  const raw = String(m[1]);
  let arr = [];
  try { arr = JSON.parse(raw.replace(/'/g, '"')); } catch (e) { arr = []; }
  if (!Array.isArray(arr) || !arr.length) {
    const re2 = /['"]([^'"]*)['"]/g;
    let x;
    while ((x = re2.exec(raw)) !== null) arr.push(x[1]);
  }
  if (!arr.length) return null;
  let sid = '';
  if (SITE.script_id) {
    try { const im = html.match(new RegExp(SITE.script_id)); if (im) sid = im[1]; } catch (e2) {}
  }
  const tpl = String(SITE.ep_url_tpl || '');
  const eps = [];
  for (let i = 0; i < arr.length; i++) {
    const rv = String(arr[i]);
    let nm = rv;
    if (/^\d{1,4}$/.test(rv)) nm = '第' + rv + '集';
    const url = tpl
      .replace('{host}', SITE.play_host || activeHost)
      .replace('{id}', sid)
      .replace('{ep}', encodeURIComponent(rv))
      .replace('{n}', String(i + 1));
    eps.push({ nid: i + 1, name: nm, href: url });
  }
  const one = { from: SITE.ep_from || '线路1', url: eps.map(function (e) { return e.name + '$' + e.href; }).join('#') };
  const ordered = orderLines([one.from], [one.url]);
  // 必须 join 成字符串：App 的 Vod.vod_play_from / vod_play_url 是 String 类型，
  // 返回 JSON 数组会被 Gson 判 JsonSyntaxException，整条 detail 直接 empty=true
  return { from: ordered.from.join('$$$'), url: ordered.url.join('$$$') };
}

function parseLines(html) {
  if (!html) return { from: '默认', url: '' };
  const se = parseScriptEps(html);
  if (se) return se;
  if (!SITE.re || !SITE.re.episode) return { from: '默认', url: '' };   // 没有剧集规则时不要空匹配死循环
  const re = new RegExp(SITE.re.episode, 'g');
  const groups = {};
  const sids = [];
  const uniq = {};
  const uniqUrl = {};
  let m;
  while ((m = re.exec(html)) !== null) {
    let href = String(m[1] || '').trim();
    let rawLabel = String(m[2] || '');
    // 有的站 title 在 href 前，正则组序会反了：谁像地址谁就是 href
    if (!/^(https?:)?\//.test(href) && /^(https?:)?\//.test(rawLabel)) {
      const t = href; href = rawLabel; rawLabel = t;
    }
    if (!href || href.indexOf('javascript:') === 0) continue;
    let sid = '1';
    let nid = '';
    const mac = href.match(/\/sid\/(\d+)\/nid\/(\d+)/);
    const ds6 = href.match(/([\d+]+)-([\d+]+)-([\d+]+)\s*\.html/);
    if (SITE.re.ep_line || SITE.re.ep_no) {   // 线路/集号写在 data-* 属性里
      const tagWin = m[0] + ' ' + html.substr(m.index, 420);
      const ln = SITE.re.ep_line ? (tagWin.match(SITE.re.ep_line) || [])[1] : null;
      const ep = SITE.re.ep_no ? (tagWin.match(SITE.re.ep_no) || [])[1] : null;
      if (ln) sid = ln;
      if (ep) nid = ep;
    }
    else if (mac) { sid = mac[1]; nid = mac[2]; }
    else if (ds6) { sid = ds6[2]; nid = ds6[3]; }
    else if (/\/play\/\d+\/(\d+)\/(\d+)/.test(href)) { const mm2 = href.match(/\/play\/\d+\/(\d+)\/(\d+)/); sid = mm2[1]; nid = mm2[2]; }
    else if (/play-(\d+)-(\d+)/.test(href)) { const mm3 = href.match(/play-(\d+)-(\d+)/); sid = mm3[1]; nid = mm3[2]; }
    else {
      const qs = href.match(/[?&]sid=(\d+)/);
      if (qs) sid = qs[1];
      else {
        const any = href.match(/(\d{2,})/);
        sid = any ? any[1] : '1';
        nid = String((groups[sid] || []).length + 1);
      }
    }
    if (SITE.ep_single) sid = '1';            // 全部剧集归到一条线路
    const full = href.indexOf('://') >= 0 ? href : resolveUrl(activeHost + '/', href);
    const key = sid + '_' + nid + '_' + full;
    let label = stripTags(rawLabel);
    // 只有符号/箭头的标签（如 "-->"）不好看，换成默认名
    if (!label || !/[\u4e00-\u9fa5A-Za-z0-9]/.test(label)) label = '第' + (nid || ((groups[sid] || []).length + 1)) + '集';
    if (label.length > 20) label = label.slice(0, 20);
    if (/^\d{1,4}$/.test(label)) label = '第' + label + '集';   // 纯数字集名统一成“第N集”
    if (uniq[key]) {
      // 同一集出现两次（详情页“立即播放”按钮 + 剧集列表项）时，取更像集名的那个
      const old = uniq[key];
      if (isGenericLabel(old.label) && !isGenericLabel(label)) {
        const arr = groups[old.sid] || [];
        for (let gi = 0; gi < arr.length; gi++) {
          if (arr[gi].href === full) { arr[gi].name = label; break; }
        }
        old.label = label;
      }
      continue;
    }
    // 同一个播放地址又出现（“立即播放”按钮 + 列表项，线路号可能不同）：只保留一条，取更像集名的标签
    if (uniqUrl[full]) {
      const old2 = uniqUrl[full];
      if (isGenericLabel(old2.label) && !isGenericLabel(label)) {
        const arr2 = groups[old2.sid] || [];
        for (let gi = 0; gi < arr2.length; gi++) {
          if (arr2[gi].href === full) { arr2[gi].name = label; break; }
        }
        old2.label = label;
      }
      continue;
    }
    uniq[key] = { sid: sid, label: label };
    uniqUrl[full] = { sid: sid, label: label };
    if (!groups[sid]) { groups[sid] = []; sids.push(sid); }
    groups[sid].push({ nid: Number(nid) || groups[sid].length + 1, name: label, href: full });
  }
  const lines = [];
  for (let i = 0; i < sids.length; i++) {
    const sid = sids[i];
    const eps = groups[sid].slice().sort(function (a, b) { return a.nid - b.nid; });
    if (eps.length) lines.push(eps.map(function (e) { return e.name + '$' + e.href; }).join('#'));
  }
  if (!lines.length) return { from: '默认', url: '' };
  // 线路名：抢得到就用（source-tab-item / swiper-slide / 线路N），否则按序号
  let names = [];
  if (SITE.re.line_names) {
    const r = new RegExp(SITE.re.line_names, 'g');
    let n;
    while ((n = r.exec(html)) !== null) {
      const label = stripTags(n[1] || '');
      if (label) names.push(label);
    }
  }
  // 线路号列表（与线路名一一对应，用于按线路号配对，避免顺序错位）
  let lineIds = [];
  if (SITE.re.line_ids) {
    const r2 = new RegExp(SITE.re.line_ids, 'g');
    let n2;
    while ((n2 = r2.exec(html)) !== null) if (n2[1]) lineIds.push(n2[1]);
  }
  const nameById = {};
  for (let i = 0; i < names.length; i++) if (lineIds[i] && !nameById[lineIds[i]]) nameById[lineIds[i]] = names[i];  // 同线路号取第一个（按钮名优先）
  const from = [];
  const nameMap = SITE.line_name_map || {};
  for (let i = 0; i < lines.length; i++) {
    const sid = sids[i];
    if (nameById[sid]) from.push(nameById[sid]);              // 按线路号配对的线路名
    else if (names[i]) from.push(names[i]);
    else if (nameMap[sid]) from.push(nameMap[sid]);           // 站点自定义「线路号→名称」表
    else if (SITE.ep_from) from.push(SITE.ep_from);           // 站点自定义线路名
    else from.push('线路' + (i + 1));
  }
  const ordered = orderLines(from, lines);
  return { from: ordered.from.join('$$$'), url: ordered.url.join('$$$') };
}

// PPnix 详情页专项解析：
//   <h1 class="product-title">片名 <span>(2026)</span> <span class="rate">8.3</span></h1>
//   <div class="product-excerpt">类型：<span>...</span></div>（导演/主演/类型/国家/又名/简介）
// 原通用逻辑只取 h1 内最后一个 span，年份/评分常取空，副标题整条为空。
function parsePpnixMeta(html) {
  const out = { year: '', rating: '', type: '', area: '', actor: '', director: '', remark: '' };
  const h1m = html.match(/<h1[^>]*class=["']product-title["'][^>]*>([\s\S]{0,400}?)<\/h1>/i);
  if (h1m) {
    const inner = h1m[1];
    const ym = inner.match(/<span[^>]*>\s*[（(]\s*((?:19|20)\d{2})\s*[）)]\s*<\/span>/i);
    if (ym) out.year = ym[1];
    const rm = inner.match(/<span[^>]*class=["'][^"']*\brate\b[^"']*["'][^>]*>\s*([^<]{1,10})\s*</i);
    if (rm) {
      const rv = rm[1].trim();
      if (rv && parseFloat(rv) !== 0) out.rating = rv;   // 0 分不显示
    }
  }
  const ex = {};
  const exre = /<div[^>]*class=["']product-excerpt["'][^>]*>\s*([^：:<]{1,8})[：:]\s*<span>([\s\S]*?)<\/span>/gi;
  let em;
  while ((em = exre.exec(html)) !== null) {
    const k = em[1].trim();
    if (!ex[k]) ex[k] = stripTags(em[2]).replace(/\s*\/\s*/g, ' / ').replace(/\s+/g, ' ').trim();
  }
  out.type = ex['类型'] || '';
  out.area = ex['国家'] || '';
  out.actor = ex['主演'] || '';
  out.director = ex['导演'] || '';
  const parts = [];
  if (out.year) parts.push(out.year);
  if (out.rating) parts.push(out.rating + '分');
  if (out.type) parts.push(out.type);
  if (out.area) parts.push(out.area);
  out.remark = parts.join(' · ');
  return out;
}

function parseDetail(html) {
  const vod = { vod_id: '', vod_name: '', vod_pic: '', vod_remarks: '', vod_content: '', vod_year: '', vod_area: '', vod_actor: '', vod_director: '', type_name: '' };
  let m = SITE.re.title ? html.match(SITE.re.title) : null;
  if (m) {
    const raw = String(m[1] || '');
    const noSpan = raw.replace(/<span[^>]*>[\s\S]*?<\/span>/gi, '');   // 去掉年份/评分标签
    vod.vod_name = (cleanTitle(noSpan) || cleanTitle(raw)).replace(/\s*[-\u50c0|].*$/, '').trim();
  }
  if (!vod.vod_name) {
    const t = html.match(/<title>([^<]{1,60})/);
    if (t) vod.vod_name = cleanTitle(t[1]).replace(/\s*[-\u50c0|].*$/, '').trim();
  }
  if (!vod.vod_name) {
    const h = html.match(/<h1[^>]*>([^<]{1,60})/);
    if (h) vod.vod_name = cleanTitle(h[1]);
  }
  if (!vod.vod_name) {
    const og = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']{1,60})["']/i);
    if (og) vod.vod_name = cleanTitle(og[1]);
  }
  // 年份：括号里的 4 位数从片名里剥离
  const ym = String(vod.vod_name || '').match(/[（(]\s*((?:19|20)\d{2})\s*[）)]\s*$/);
  if (ym) {
    vod.vod_year = ym[1];
    vod.vod_name = vod.vod_name.replace(/[（(]\s*(?:19|20)\d{2}\s*[）)]\s*$/, '').trim();
  }
  // 详情页备注（显式规则；命中块内多个 span 时取最后一个）
  if (SITE.re.detail_remarks) {
    const dr = html.match(SITE.re.detail_remarks);
    if (dr && dr[1]) {
      let txt = String(dr[1]);
      if (txt.indexOf('<span') >= 0) {
        const spans = [];
        const sre = /<span[^>]*>([\s\S]*?)<\/span>/g;
        let sm;
        while ((sm = sre.exec(txt)) !== null) { const t2 = stripTags(sm[1]).trim(); if (t2) spans.push(t2); }
        if (spans.length) txt = spans[spans.length - 1];
      }
      const rr = stripTags(txt).trim();
      if (rr) vod.vod_remarks = rr;
    }
  }
  // PPnix 专项：年份/评分/类型/国家/导演/主演 -> 副标题与详情字段
  const pm = parsePpnixMeta(html);
  if (pm.year && !vod.vod_year) vod.vod_year = pm.year;
  if (pm.type && !vod.type_name) vod.type_name = pm.type;
  if (pm.area && !vod.vod_area) vod.vod_area = pm.area;
  if (pm.actor && !vod.vod_actor) vod.vod_actor = pm.actor;
  if (pm.director && !vod.vod_director) vod.vod_director = pm.director;
  if (pm.remark) vod.vod_remarks = pm.remark;
  if (SITE.re.pic) {
    m = html.match(SITE.re.pic);
    if (m && usableUrl(m[1])) vod.vod_pic = resolveUrl(activeHost + '/', m[1]);
  }
  if (!vod.vod_pic) {
    const og = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i);
    if (og && usableUrl(og[1])) vod.vod_pic = resolveUrl(activeHost + '/', og[1]);
  }
  if (!vod.vod_pic) {
    const bg = html.match(/background-image:\s*url\(\s*['"]?([^'")\s]+)/i);
    if (bg && usableUrl(bg[1])) vod.vod_pic = resolveUrl(activeHost + '/', bg[1]);
  }
  if (!vod.vod_pic) {
    const im = html.match(/<img[^>]+(?:data-original|data-src|src)=["']([^"']+)["']/i);
    if (im && usableUrl(im[1])) vod.vod_pic = resolveUrl(activeHost + '/', im[1]);
  }
  if (SITE.re.desc) {
    m = html.match(SITE.re.desc);
    if (m) vod.vod_content = stripTags(m[1]).slice(0, 500);
  }
  if (!vod.vod_content) {
    const meta = html.match(/<meta[^>]+(?:name|property)=["'](?:description|og:description)["'][^>]+content=["']([^"']{10,600})/i);
    if (meta) vod.vod_content = stripTags(meta[1]).slice(0, 500);
  }
  return vod;
}


// 把各种"半 JSON"修成能 parse 的样子：键加引号、单引号转双引号、解转义斜杠
function repairJson(raw) {
  let out = String(raw == null ? '' : raw).replace(/\\\//g, '/');
  if (out.indexOf("'") >= 0) out = out.replace(/'/g, '"');
  out = out.replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/g, '$1"$2":');
  return out;
}

// 播放页取 JSON：平衡括号扫描，兼容单引号与转义斜杠
function parsePlayerJson(html, marker) {
  const key = marker || SITE.play_data;
  if (!key) return null;
  const at = html.indexOf(key);
  if (at < 0) return null;
  let start = html.indexOf('{', at);
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let quote = '';
  let escaped = false;
  for (let i = start; i < html.length; i++) {
    const c = html.charAt(i);
    if (inStr) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === quote) inStr = false;
      continue;
    }
    if (c === '"' || c === "'") { inStr = true; quote = c; }
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) {
        const raw = html.slice(start, i + 1);
        try {
          return JSON.parse(raw.replace(/\\\//g, '/'));
        } catch (e) {}
        try {
          return JSON.parse(repairJson(raw));
        } catch (e2) {}
        return null;
      }
    }
  }
  return null;
}

// 播放页兜底：直接找 m3u8 / iframe
function parseDirectPlay(html) {
  const m3 = html.match(/https?:\/\/[^\s"'<>]+\.m3u8[^\s"'<>]*/);
  if (m3) return { url: m3[0], sniff: false };   // 直链播放列表：直连，不嗅探
  const iframe = html.match(/<iframe[^>]+src=["']([^"']+)["']/i);
  if (iframe) {
    let src = iframe[1].trim();
    if (src.indexOf('//') === 0) src = 'https:' + src;
    return { url: src, sniff: true, iframe: true };
  }
  return null;
}


// latin1 串 -> UTF-8（用于 decodeURIComponent(escape(x)) 的纯 JS 等价物）
function latin1ToUtf8(str) {
  const s = String(str == null ? '' : str);
  let out = '';
  for (let i = 0; i < s.length; i++) out += '%' + ('00' + s.charCodeAt(i).toString(16)).slice(-2);
  try { return decodeURIComponent(out); } catch (e) { return s; }
}

// 站点播放器 MAC_PLAY_CONFIG + /player_api.php 的换流（requestUrl 是加密串，需 md5 token）
async function resolveMacPlay(html) {
  try {
    const cfg = parsePlayerJson(html, 'MAC_PLAY_CONFIG');
    if (!cfg) return '';
    const direct = String(cfg.directUrl || '');
    if (/^https?:\/\//i.test(direct) && /m3u8/i.test(direct)) return direct;
    const requestUrl = String(cfg.requestUrl || '');
    if (!requestUrl) return '';
    const ts = Math.floor(Date.now() / 1000);
    const token = typeof md5X === 'function' ? md5X(String(cfg.baseKey || '') + ts) : '';
    if (!token) return '';
    const path = SITE.api_path || '/player_api.php';
    const body = 'url=' + enc(requestUrl) + '&timestamp=' + ts + '&token=' + token;
    const resp = await req(activeHost + path, {
      method: 'POST',
      headers: { 'User-Agent': UA, Referer: originOf(activeHost + '/'), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body,
      timeout: TIMEOUT,
    });
    const text = resp && typeof resp.content === 'string' ? resp.content : '';
    if (!text) return '';
    let data = {};
    try { data = JSON.parse(text) || {}; } catch (e) { data = {}; }
    let payload = '';
    try {
      payload = latin1ToUtf8(b64Decode(String(data.data || '').split('').reverse().join('')));
    } catch (e) { return ''; }
    let parsed = {};
    try { parsed = JSON.parse(payload) || {}; } catch (e) { return ''; }
    const jm = String(parsed.jmurl || parsed.url || '').replace(/\\\//g, '/');
    return /^https?:\/\//i.test(jm) ? jm : '';
  } catch (e) { return ''; }
}

/* -------------------------------- 六个路由 -------------------------------- */

const SOURCE_VERSION = 'v3.2-20261201';
function init(cfg) {
  // 返回版本号：在 App 的源配置里能直接看到当前加载的是哪一版
  return 'PPnix ' + SOURCE_VERSION;
  for (const k in pageCache) if (Object.prototype.hasOwnProperty.call(pageCache, k)) delete pageCache[k];
  return true;
}

async function home(filter) {
  try {
    let classes = [];
    if (SITE.re.nav) {
      const html = await getPage('/');
      classes = parseClasses(html);
    }
    if (!classes.length) classes = SITE.classes.slice();
    const filters = {};
    for (let i = 0; i < classes.length; i++) filters[classes[i].type_id] = [];
    return JSON.stringify({ class: classes, filters: filters });
  } catch (e) {
    return JSON.stringify({ class: SITE.classes, filters: {} });
  }
}

async function homeVod() {
  try {
    const html = await getPage('/');
    const list = parseVods(html).slice(0, 24);
    return JSON.stringify({ list: list });
  } catch (e) {
    return JSON.stringify({ list: [] });
  }
}

function listUrl(tid, pg) {
  const p = pageOf(pg);
  const off = Number(SITE.pg_offset || 0);
  if (SITE.paging === 'local') return SITE.urls.list.replace('{tid}', enc(tid)).replace('{pg}', String(p + off));
  if (p <= 1) return SITE.urls.list.replace('{tid}', enc(tid)).replace('{pg}', String(1 + off));
  if (SITE.urls.list_p) return SITE.urls.list_p.replace('{tid}', enc(tid)).replace('{pg}', String(p + off));
  return SITE.urls.list.replace('{tid}', enc(tid)).replace('{pg}', String(p + off));
}

async function category(tid, pg, filter, extend) {
  const page = pageOf(pg);
  try {
    // tid 兜底：客户端可能传数字/中文分类名；非本站 type_id 时落到第一个分类
    let t = String(tid == null ? '' : tid).trim();
    let tidOk = false;
    for (let ci = 0; ci < SITE.classes.length; ci++) {
      if (String(SITE.classes[ci].type_id) === t) { tidOk = true; break; }
    }
    if (!tidOk && SITE.classes.length) t = String(SITE.classes[0].type_id);
    const html = await getPage(listUrl(t, page));
    const items = parseVods(html);
    if (SITE.paging === 'local') {
      const pageCount = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
      const list = page <= pageCount ? items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE) : [];
      return JSON.stringify({ page: page, pagecount: Math.max(pageCount, page), limit: PAGE_SIZE, total: items.length, list: list });
    }
    return JSON.stringify({ page: page, pagecount: 9999, limit: PAGE_SIZE, total: 999999, list: items });
  } catch (e) {
    return JSON.stringify({ page: page, pagecount: 1, limit: PAGE_SIZE, total: 0, list: [] });
  }
}

function detailPath(id) {
  let raw = id;
  if (Array.isArray(raw)) raw = raw.length ? raw[0] : '';
  raw = String(raw == null ? '' : raw).trim();
  if (/^https?:\/\//i.test(raw)) return pathWithQuery(String(raw).split('#')[0]);
  if (raw.charAt(0) === '/') return raw;
  const vid = /^\d+$/.test(raw) ? raw : raw.replace(/^\/+/, '');
  if (SITE.urls.detail_one) return SITE.urls.detail_one.replace('{id}', vid);
  return SITE.urls.detail.replace('{id}', vid);
}

// 抓取失败时的诊断条目（规则 9）：区分"无结果"与"请求失败"，
// 否则 App 只显示"播放页没数据"，用户会以为源坏了。
function diagVod(id, path, reason) {
  return {
    vod_id: String(id == null ? '' : id),
    vod_name: 'PPnix 播放页无数据 [' + SOURCE_VERSION + ']',
    vod_pic: '',
    vod_remarks: String(reason || '抓取失败'),
    vod_content: '请求 ' + activeHost + path + ' 返回空或异常页面（PPnix 站点偶发抖动 / 跳转中转页 / 结构变化）。请返回列表重新进入，或稍后重试。',
    vod_play_from: 'PPnix',
    vod_play_url: ''
  };
}

async function detail(id) {
  try {
    const path = detailPath(id);
    const html = await getPage(path);
    if (!isValidPage(html)) {
      // 返回空 list 会让 App 显示成"播放页没数据"，用户只会以为源坏了。
      // 区分"无结果"与"请求失败"：给一条写明原因的诊断条目（规则 9）。
      return JSON.stringify({ list: [diagVod(id, path, '抓取超时/空响应')] });
    }
    const detailUrl = activeHost + path;
    const vod = parseDetail(html);
    const lines = parseLines(html);
    // 页面能打开但没有剧集数据（常见于 302 中转页 / 验证页 / 站点改版）：
    // 同样给诊断条目，别让用户看到"线路在、集数空"的半截播放页
    if (!lines || !lines.url) {
      return JSON.stringify({ list: [diagVod(id, path, '页面结构异常/未取到剧集')] });
    }
    let vid = String(id == null ? '' : id).trim();
    if (Array.isArray(vid)) vid = vid.length ? vid[0] : '';
    const idm = vid.match(/(\d+)/);
    vod.vod_id = /^\//.test(vid) ? vid : (idm ? idm[1] : vid);
    if (!vod.vod_name) vod.vod_name = '未知影片';
    vod.vod_play_from = Array.isArray(lines.from) ? lines.from.join('$$$') : String(lines.from || '');
    vod.vod_play_url = Array.isArray(lines.url) ? lines.url.join('$$$') : String(lines.url || '');
    return JSON.stringify({ list: [vod] });
  } catch (e) {
    return JSON.stringify({ list: [] });
  }
}

function playResult(url, extra) {
  if (!url) return JSON.stringify({ parse: 0, url: '', msg: (extra && extra.msg) || '解析失败，请换线路' });
  const out = { parse: 0, url: url, header: { 'User-Agent': UA } };
  out.Header = out.header;
  const low = String(url).toLowerCase().split('?')[0];
  if (low.indexOf('.m3u8') >= 0 || low.indexOf('/m3u8') >= 0) out.format = MIME_HLS;
  else if (low.indexOf('.mpd') >= 0) out.format = 'application/dash+xml';
  else if (low.indexOf('.mp4') >= 0 || low.indexOf('/mp4') >= 0) out.format = 'video/mp4';
  if (extra && extra.sniff) out.parse = 1;
  return JSON.stringify(out);
}

async function play(flag, id) {
  try {
    let raw = id;
    if (Array.isArray(raw)) raw = raw.length ? raw[0] : '';
    raw = String(raw == null ? '' : raw).trim();
    if (!raw) return playResult('', { msg: '缺少播放地址' });
    // 站点已直接给出 m3u8/mp4 直链（如 PPnix 的 /info/m3u8/{id}/{ep}.m3u8）：
    // 直接 parse=0 返回，不再把播放列表当"页面"重抓一遍（白白再下载 200+KB，实测单次 6~24s），
    // 也不再退回 parse=1 嗅探解析 —— 这正是"点播放后半天不出画"的主因。
    if (/\.m3u8(\?|$)/i.test(raw) || /\.mp4(\?|$)/i.test(raw)) return playResult(raw);
    let path = raw;
    if (/^https?:\/\//i.test(raw)) path = pathWithQuery(String(raw).split('#')[0]);
    if (!path) return playResult('', { msg: '播放地址为空' });
    if (SITE.play_pass_page) return playResult(activeHost + path, { sniff: true });
    const html = await getPage(path);
    if (!html) return playResult('', { msg: '播放页获取失败' });
    const data = parsePlayerJson(html);
    if (data && data.url) {
      const real = decodePlayUrl(data.url, data.encrypt);
      if (real) return playResult(real);
    }
    if (SITE.play_fixed) return playResult(SITE.play_fixed);
    if (SITE.re.play_url) {          // 站点自带直链变量（如 var now = "https://.../play/xxx"）
      const pu = html.match(SITE.re.play_url);
      if (pu && pu[1]) return playResult(pu[1]);
    }
    const b64m = html.match(/base64decode\s*\(\s*["']([A-Za-z0-9+/=]{8,})["']\s*\)/i);
    if (b64m) { const dec = b64Decode(b64m[1]); if (dec && /^https?:/i.test(dec)) return playResult(dec); }
    const direct = parseDirectPlay(html);
    if (direct) return playResult(direct.url, { sniff: !!direct.sniff });
    if (SITE.play_flow === 'macplay') {
      const real = await resolveMacPlay(html);
      if (real) return playResult(real);
    }
    // 兜底：把播放页交给 App 播放器自行嗅探（与 py 版 parse=1 行为一致）
    return playResult(activeHost + path, { sniff: true });
  } catch (e) {
    return playResult('', { msg: '播放解析异常' });
  }
}

async function search(wd, quick, pg) {
  const page = pageOf(pg);
  const keyword = String(wd == null ? '' : wd).trim();
  if (!keyword) return JSON.stringify({ page: page, pagecount: 1, limit: PAGE_SIZE, total: 0, list: [] });
  let items = [];
  let ok = false;
  if (SITE.urls.search) {
    try {
      const html = await getPage(SITE.urls.search.replace('{kw}', enc(keyword)).replace('{pg}', String(page)));
      if (html) {
        const list = parseVods(html);
        items = list;
        ok = true;
      }
    } catch (e) {}
  }
  if (!ok || !items.length) {
    // 站点搜索页常是空模板：首页 + 各分类页本地索引兜底
    const pages = [];
    try { pages.push(await getPage('/')); } catch (e) {}
    const classes = SITE.classes;
    const tasks = [];
    for (let i = 0; i < classes.length; i++) tasks.push(getPage(listUrl(classes[i].type_id, 1)));
    let all = [];
    try { all = await Promise.all(tasks); } catch (e) { all = []; }
    const seen = {};
    for (const h of pages) {
      for (const v of parseVods(h)) if (!seen[v.vod_id]) { seen[v.vod_id] = true; items.push(v); }
    }
    for (let i = 0; i < all.length; i++) {
      for (const v of parseVods(all[i])) if (!seen[v.vod_id]) { seen[v.vod_id] = true; items.push(v); }
    }
    const needle = keyword.replace(/\s+/g, '').toLowerCase();
    const hits = items.filter(function (v) {
      return String(v.vod_name || '').replace(/\s+/g, '').toLowerCase().indexOf(needle) >= 0;
    });
    items = hits;
  }
  const pageCount = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const list = page <= pageCount ? items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE) : [];
  return JSON.stringify({ page: page, pagecount: Math.max(pageCount, page), limit: PAGE_SIZE, total: items.length, list: list });
}

/* --------------------------------- 导出 --------------------------------- */

export function __jsEvalReturn() {
  return { init, home, homeVod, category, detail, play, search };
}