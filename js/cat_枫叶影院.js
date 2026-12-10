/*
 * App 端 cat 源（QuickJS 契约）——枫叶影院
 * 由 /home/spider/py/枫叶影院.py 转换而来，生成时间 2026-11-30 14:52
 *
 * 站点：https://maihaolian.com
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
  "name": "枫叶影院",
  "hosts": [
    "https://maihaolian.com"
  ],
  "classes": [
    {
      "type_id": "2",
      "type_name": "电视剧"
    },
    {
      "type_id": "1",
      "type_name": "电影"
    },
    {
      "type_id": "4",
      "type_name": "动漫"
    },
    {
      "type_id": "3",
      "type_name": "综艺"
    },
    {
      "type_id": "5",
      "type_name": "短剧"
    }
  ],
  "urls": {
    "list": "/cupfox-list/{tid}-----------.html",
    "detail": "/detail/{id}.html"
  },
  "paging": "local",
  "play_data": "player_aaaa",
  "re": {
    "detail_href": "/detail/\\d+\\.html",
    "detail_id": "detail/([\\d]+)\\.html",
    "episode": "<a[^>]+href=[\"'](/play/[^\"']+\\.html)[\"'][^>]*>\\s*(?:<[^>]+>\\s*)*([^<]{1,25})",
    "title": "<h3[^>]*class=[\"'][^\"']*slide-info-title[^\"']*[\"'][^>]*>([^<]{1,60})</h3>",
    "line_names": "<a[^>]*class=[\"'][^\"']*swiper-slide[^\"']*[\"'][^>]*aria-label=[\"']\\d+\\s*/\\s*\\d+[\"'][^>]*>([\\s\\S]{0,200}?)</a>",
    "line_ids": "<a[^>]*class=[\"'][^\"']*swiper-slide[^\"']*[\"'][^>]*aria-label=[\"'](\\d+)\\s*/\\s*\\d+[\"']"
  },
};

const UA = 'Mozilla/5.0 (Linux; Android 13; SM-S9080) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const TIMEOUT = 9000;
const RETRY = 1;                 // 单域重试次数（影视站普遍抖，重试一次基本都能回来）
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

// 站点首访会返回 JS 挑战页（<title>加载中</title>），JS 里带一个 token，
// 浏览器把它写进 pddf_t Cookie 后重放同一路径才是正常页面。
// 这里保存 token，后续所有请求都带上 Cookie，避免每次都撞挑战页。
let challengeToken = '';
let challengeAt = 0;
const CHALLENGE_TTL = 12 * 3600 * 1000;

function siteHeaders(url) {
  const h = {
    'User-Agent': UA,
    Referer: originOf(url),
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9',
  };
  const jar = jarCookieHeader();
  if (challengeToken && Date.now() - challengeAt < CHALLENGE_TTL) {
    h.Cookie = jar ? (jar.indexOf('pddf_t=') >= 0 ? jar : 'pddf_t=' + challengeToken + '; ' + jar)
                   : 'pddf_t=' + challengeToken;
  } else if (jar) {
    h.Cookie = jar;
  }
  return h;
}

async function httpGet(url) {

// 编码自愈：部分宿主（及部分测试台）用 latin1/ISO-8859-1 解码响应体，
// 中文会变成乱码。若还原成 UTF-8 后汉字明显变多，说明原来是误读，用还原结果。
function countCjk(s) {
  var n = 0;
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if (c >= 0x4e00 && c <= 0x9fa5) n++;
  }
  return n;
}
function fixEncoding(html) {
  if (!html) return html;
  try {
    var fixed = decodeURIComponent(escape(html));
    if (countCjk(fixed) > countCjk(html)) return fixed;
  } catch (e) {}
  return html;
}

  try {
    const resp = await req(url, { method: 'GET', headers: siteHeaders(url), timeout: TIMEOUT });
    if (resp && typeof resp.content === 'string') {
      absorbCookies(resp.headers, url);
      const body = fixEncoding(resp.content);
      if (!isChallengePage(body)) return body;
      // 挑战页：取 token → 写 Cookie → 立刻重放一次
      const tok = extractChallengeToken(body);
      if (tok) {
        challengeToken = tok;
        challengeAt = Date.now();
        cookieJar['pddf_t'] = tok;
        try {
          const r2 = await req(url, { method: 'GET', headers: siteHeaders(url), timeout: TIMEOUT });
          if (r2 && typeof r2.content === 'string') {
            absorbCookies(r2.headers, url);
            const b2 = fixEncoding(r2.content);
            if (!isChallengePage(b2)) return b2;
          }
        } catch (e2) {}
      }
      return '';   // 挑战没过：当作没取到，交由上层走兜底
    }
  } catch (e) {}
  return '';
}

function httpGetSync(url) {                     // play 用：不落缓存，失败立刻换域名
  return httpGet(url);
}

// 站点新增的 JS 挑战页：<title>加载中</title> + document.cookie="pddf_t=..."，识别并取 token
function isChallengePage(html) {
  if (!html) return false;
  if (html.indexOf('pddf_t=') >= 0) return true;
  return html.indexOf('document.cookie') >= 0 && html.indexOf('加载中') >= 0;
}

function extractChallengeToken(html) {
  if (!html) return '';
  const m = /var\s+t\s*=\s*["']([0-9a-zA-Z]{8,})["']/.exec(html);
  if (m) return m[1];
  const m2 = /pddf_t\s*=\s*["']([0-9a-zA-Z]{8,})["']/.exec(html);
  return m2 ? m2[1] : '';
}

// 站点对列表类路径（/cupfox-list/*、/label/*、/search*）强制「系统安全验证」，
// 只有首页、详情页、播放页、/rss/baidu.xml 能正常访问。识别到验证码页就立刻放弃。
function isVerifyPage(html) {
  if (!html) return false;
  return html.indexOf('mac_verify') >= 0 || html.indexOf('系统安全验证') >= 0 ||
         html.indexOf('请输入5位验证码') >= 0 || html.indexOf('captcha.php') >= 0;
}

/* ---------------- 会话 Cookie 罐 ----------------
 * 站点会下发 pddf_t（JS 挑战）与 PHPSESSID 等 Cookie，这里统一收着并随请求带回，
 * 少一些无谓的挑战往返。（图形验证码不做自动识别：识别率不够，且错几次就被锁。）
 */
let cookieJar = {};                 // 站点下发的 cookie

function jarCookieHeader() {
  const names = Object.keys(cookieJar);
  if (!names.length) return '';
  const parts = [];
  for (let i = 0; i < names.length; i++) parts.push(names[i] + '=' + cookieJar[names[i]]);
  return parts.join('; ');
}

// 把响应里的 Set-Cookie 收进罐子（兼容 string / array / 其它形态）
// 只收本站的 cookie：解析接口等第三方域名的 cookie 不混进来
function absorbCookies(headers, fromUrl) {
  if (!headers) return;
  if (fromUrl) {
    const ho = originOf(fromUrl);
    let siteOk = false;
    for (let i = 0; i < SITE.hosts.length; i++) if (originOf(SITE.hosts[i]) === ho) siteOk = true;
    if (!siteOk) return;
  }
  let raw = '';
  try {
    const keys = ['set-cookie', 'Set-Cookie', 'set_cookie'];
    for (let i = 0; i < keys.length && !raw; i++) {
      if (headers[keys[i]] !== undefined && headers[keys[i]] !== null) raw = headers[keys[i]];
    }
    if (!raw && typeof headers === 'object') {
      for (const k in headers) {
        if (k && k.toLowerCase() === 'set-cookie') { raw = headers[k]; break; }
      }
    }
  } catch (e) { return; }
  if (!raw) return;
  if (Array.isArray(raw)) raw = raw.join('\n');
  else if (typeof raw !== 'string') { try { raw = JSON.stringify(raw); } catch (e) { raw = ''; } }
  if (!raw) return;
  const chunks = String(raw).split(/\n|(?=,[^;]+?=)/);
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i].trim();
    if (!c) continue;
    const first = c.split(';')[0];
    const eq = first.indexOf('=');
    if (eq <= 0) continue;
    const nm = first.slice(0, eq).trim();
    const vl = first.slice(eq + 1).trim();
    if (!nm) continue;
    if (!vl || /expires=thu, 01 jan 1970/i.test(c)) delete cookieJar[nm];
    else cookieJar[nm] = vl;
  }
}

async function getPage(pathOrUrl) {
  const isFull = /^https?:\/\//i.test(pathOrUrl);
  const rel = pathOrUrl.charAt(0) === '/' ? pathOrUrl : '/' + pathOrUrl;   // 路径必须以 / 开头
  let url = isFull ? pathOrUrl : activeHost + rel;
  if (/^https?:\/\//i.test(pathOrUrl)) return httpGet(pathOrUrl);   // 统一走 httpGet（含挑战页重放）
  const hit = pageCache[url];
  if (hit && Date.now() - hit.t < INDEX_TTL) return hit.html;
  let html = '';
  const hosts = [activeHost];
  for (let i = 0; i < SITE.hosts.length; i++) if (SITE.hosts[i] !== activeHost) hosts.push(SITE.hosts[i]);
  for (let h = 0; h < hosts.length; h++) {
    let body = '';
    for (let t = 0; t < RETRY && !body; t++) {
      body = await httpGet(hosts[h] + rel);
      if (body && isVerifyPage(body)) { body = ''; break; }   // 验证码页：不重试、不缓存
    }
    if (body) { html = body; activeHost = hosts[h]; url = hosts[h] + rel; break; }
  }
  if (html) pageCache[url] = { t: Date.now(), html: html };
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
// 站点 <title> 是 SEO 串：《现在就出发第四季》综艺在线观看高清版_全集免费观看
function fyCleanTitle(s) {
  let t = String(stripTags(s == null ? '' : s)).trim();
  const raw = t;
  t = t.replace(/^(电影|电视剧|动漫|综艺|短剧)在线观看.*$/, '');
  t = t.replace(/[_-—].*$/, '');
  t = t.replace(/^《/, '').replace(/》$/, '');
  t = t.replace(/^(电影|电视剧|动漫|综艺|短剧)/, '');
  t = t.replace(/\s+/g, ' ').trim();
  return t || raw;
}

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
      .replace('{host}', activeHost)
      .replace('{id}', sid)
      .replace('{ep}', encodeURIComponent(rv))
      .replace('{n}', String(i + 1));
    eps.push({ nid: i + 1, name: nm, href: url });
  }
  const one = { from: SITE.ep_from || '线路1', url: eps.map(function (e) { return e.name + '$' + e.href; }).join('#') };
  return orderLines([one.from], [one.url]);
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
      let label = stripTags(n[1] || '').replace(/\(\d+\)/g, '').replace(/&nbsp;/g, '').trim();
      label = label.replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, '').trim();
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

// 详情页 info 区：<div class="detail-info">…<h3 class="slide-info-title">片名</h3>
//   <div class="slide-info">2026-12-01</div>
//   <div class="slide-info"><strong>类型:</strong>真人秀,大陆综艺</div> …
function fyMeta(html, vod) {
  if (!html || !vod) return;
  const block = /<div[^>]*class="[^"]*detail-info[^"]*"[^>]*>([\s\S]{0,2500}?)<\/div>\s*<\/div>/.exec(html);
  const scope = block ? block[1] : html;
  const rows = scope.match(/<div[^>]*class="[^"]*slide-info[^"]*"[^>]*>[\s\S]{0,300}?<\/div>/g) || [];
  const parts = [];
  for (const row of rows) {
    const txt = stripTags(row).trim();
    if (!txt) continue;
    const g = /^(类型|演员|主演|导演|年份|地区|语言|连载|更新)\s*[::]/.exec(txt);
    const key = g ? g[1] : '';
    const val = txt.replace(/^[^:：]*[::]\s*/, '').trim();
    if (!val) continue;
    if (key === '类型' || key === '地区' || key === '年份') { parts.push(val); if (key === '类型') vod.type_name = val; }
    else if (key === '演员' || key === '主演') vod.vod_actor = val;
    else if (key === '导演') vod.vod_director = val;
    else if (key === '连载') vod.vod_serial = val;
    else if (/^\d{4}-\d{2}-\d{2}$/.test(txt)) vod.vod_year = txt.slice(0, 4);
  }
  if (parts.length) vod.vod_remarks = parts.join(' · ');
}

function parseDetail(html) {
  const vod = { vod_id: '', vod_name: '', vod_pic: '', vod_remarks: '', vod_content: '' };
  let m = SITE.re.title ? html.match(SITE.re.title) : null;
  if (m) {
    const raw = String(m[1] || '');
    const noSpan = raw.replace(/<span[^>]*>[\s\S]*?<\/span>/gi, '');   // 去掉年份/评分标签
    vod.vod_name = (cleanTitle(noSpan) || cleanTitle(raw)).replace(/\s*[-\u50c0|].*$/, '').trim();
  }
  if (!vod.vod_name) {
    const t = html.match(/<title>([^<]{1,60})/);
    if (t) vod.vod_name = fyCleanTitle(t[1]).replace(/\s*[-\u50c0|].*$/, '').trim();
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
  fyMeta(html, vod);          // 枫叶详情元信息（类型/主演/年份）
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
  if (m3 && !isDemoUrl(m3[0])) return { url: m3[0], sniff: false };   // 直链播放列表：直连，不嗅探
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
    if (/^https?:\/\//i.test(direct) && /m3u8/i.test(direct) && !isDemoUrl(direct)) return direct;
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

function init(cfg) {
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

// tid 兼容：不同客户端可能传 type_id("2")、中文名("电视剧") 或序号(1)
// 直接拿 tid 去比分类编号，客户端传中文名时就会 0 条（分类空白）
function resolveTid(tid) {
  const s = String(tid == null ? '' : tid).trim();
  if (!s) return '';
  for (let i = 0; i < SITE.classes.length; i++) if (SITE.classes[i].type_id === s) return SITE.classes[i].type_id;
  const norm = s.replace(/[\s\u3000]/g, '');
  for (let i = 0; i < SITE.classes.length; i++) {
    if (SITE.classes[i].type_name.replace(/[\s\u3000]/g, '') === norm) return SITE.classes[i].type_id;
  }
  const n = parseInt(s, 10);
  if (n >= 1 && n <= SITE.classes.length) return SITE.classes[n - 1].type_id;
  for (let i = 0; i < SITE.classes.length; i++) {
    const cn = SITE.classes[i].type_name.replace(/[\s\u3000]/g, '');
    if (cn && (norm.indexOf(cn) >= 0 || cn.indexOf(norm) >= 0)) return SITE.classes[i].type_id;
  }
  return s;
}

// 首页区块标题 → 分类 tid（电视剧2 / 电影1 / 动漫4 / 综艺3 / 短剧5）
function blockNameToTid(name) {
  const s = String(name == null ? '' : name).trim();
  if (s.indexOf('短剧') >= 0) return '5';
  if (s.indexOf('剧') >= 0) return '2';
  if (s.indexOf('电影') >= 0) return '1';
  if (s.indexOf('动漫') >= 0) return '4';
  if (s.indexOf('综艺') >= 0) return '3';
  return '';
}

// 首页卡片专用解析：
// <a class="public-list-exp" href="/detail/96240.html" title="片名">
//   <img data-src="封面"><span class="public-prb"><i>更新至第07集</i></span></a>
// 每个影片有「图片链接 + 标题链接」两个 href，用 seen 去重（保留先出现的带封面那个）
function parseHomeCards(scope) {
  const out = [], seen = {};
  if (!scope) return out;
  const re = /<a[^>]+href=["']\/detail\/(\d+)\.html["'][^>]*title=["']([^"']{1,60})["'][^>]*>([\s\S]{0,800}?)<\/a>/g;
  let m;
  while ((m = re.exec(scope)) !== null) {
    const id = m[1], name = m[2].trim();
    if (!id || !name || seen[id]) continue;
    seen[id] = 1;
    let pic = '';
    const im = /<img[^>]+data-src=["']([^"']+)["']/.exec(m[3]);
    if (im) pic = decodeEntities(im[1]);
    let remark = '';
    const pr = /<span[^>]*class=["'][^"']*public-prb[^"']*["'][^>]*>([\s\S]{0,80}?)<\/span>/.exec(m[3]);
    if (pr) remark = stripTags(pr[1]).trim();
    if (!remark) {
      const pt = /<span[^>]*class=["'][^"']*public-prt[^"']*["'][^>]*>([\s\S]{0,60}?)<\/span>/.exec(m[3]);
      if (pt) remark = stripTags(pt[1]).trim();
    }
    out.push({ vod_id: id, vod_name: name, vod_pic: pic, vod_remarks: remark });
  }
  return out;
}

// 站点分类页 /cupfox-list/* 会被「系统安全验证」拦（返回验证码页，0 条影片），
// 这时回退到首页对应区块（this-name 是区块标题），保证分类有数据
function parseHomeBlock(html, tid) {
  if (!html) return [];
  const NAME_RE = /<h2[^>]*class="[^"]*this-name[^"]*"[^>]*>([^<]{1,12})<\/h2>/g;
  const marks = [];
  let m;
  while ((m = NAME_RE.exec(html)) !== null) marks.push({ p: m.index, end: NAME_RE.lastIndex, name: stripTags(m[1]).trim() });
  const want = String(tid);
  for (let i = 0; i < marks.length; i++) {
    if (blockNameToTid(marks[i].name) !== want) continue;
    const to = i + 1 < marks.length ? marks[i + 1].p : html.length;
    const scope = html.slice(marks[i].end, to);
    const cards = parseHomeCards(scope);
    return cards.length ? cards : parseVods(scope);
  }
  return [];
}

async function category(tid, pg, filter, extend) {
  const page = pageOf(pg);
  tid = resolveTid(tid);
  try {
    // 站点的列表路径（/cupfox-list/*、/label/*）100% 被「系统安全验证」拦截，
    // 再打一次必然失败，只会白等并加重验证 → 直接用首页区块
    const home = await getPage('/');
    let items = parseHomeBlock(home, tid);
    if (!items.length) {
      const html = await getPage(listUrl(tid, page));   // 兜底：万一以后放开了
      items = parseVods(html);
    }
    if (!items.length && isVerifyPage(home)) {
      // 区分「无结果」与「请求失败」：站点拦截时给诊断卡，不留空白
      return JSON.stringify({ page: page, pagecount: 1, limit: PAGE_SIZE, total: 1, list: [{
        vod_id: '0', vod_name: '枫叶影院：站点安全验证拦截', vod_pic: '', vod_remarks: '点开查看',
        vod_content: '枫叶影院对列表路径启用了人机验证，分类暂时取不到数据。可先用「推荐」或搜索浏览。'
      }] });
    }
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

async function detail(id) {
  try {
    const path = detailPath(id);
    const html = await getPage(path);
    if (!html || html.length < 200) return JSON.stringify({ list: [] });
    const detailUrl = activeHost + path;
    const vod = parseDetail(html);
    const lines = parseLines(html);
    let vid = String(id == null ? '' : id).trim();
    if (Array.isArray(vid)) vid = vid.length ? vid[0] : '';
    const idm = vid.match(/(\d+)/);
    vod.vod_id = /^\//.test(vid) ? vid : (idm ? idm[1] : vid);
    if (!vod.vod_name) vod.vod_name = '未知影片';
    // 副标题补集数：用实际解析出的第一线路集数（站点的「连载:更新至20261201期」是日期不是集数）
    const firstLine = String(lines.url || '').split('$$$')[0];
    const epCount = firstLine ? firstLine.split('#').length : 0;
    if (epCount > 0) {
      const base = String(vod.vod_remarks || '').replace(/\s*[·|]?\s*更新到?\d+集\s*$/, '').trim();
      vod.vod_remarks = (base ? base + ' · ' : '') + '更新到' + epCount + '集';
    }
    vod.vod_play_from = lines.from;
    vod.vod_play_url = lines.url;
    return JSON.stringify({ list: [vod] });
  } catch (e) {
    return JSON.stringify({ list: [] });
  }
}

// 播放页真正带 m3u8 的 JSON 变量名不固定（player_aaaa 只有 flag/encrypt/link），
// 直接在页面里找 "url":"...m3u8..." 最稳
function findM3u8(html) {
  if (!html) return '';
  const m = /"url"\s*:\s*"([^"]*?\.m3u8[^"]*)"/i.exec(html);
  if (!m) return '';
  return m[1].replace(/\\\//g, '/');
}

// 播放线路代码 → 解析接口前缀（对应站点 /static/js/playerconfig.js 的 MacPlayerConfig.player_list）
const PLAY_PARSE_MAP = {
  co: 'https://zzrs.mfdyvip.com/player/?url=',
  BBA: 'https://zzrs.mfdyvip.com/player/?url=',
  vwnet: 'https://zzrs.mfdyvip.com/player/?url=',
  YYNB: 'https://zzrs.mfdyvip.com/player/?url=',
  qiyi: 'https://zzrs.mfdyvip.com/player/?url=',
  bilibili: 'https://zzrs.mfdyvip.com/player/?url=',
  qq: 'https://zzrs.mfdyvip.com/player/?url=',
  youku: 'https://zzrs.mfdyvip.com/player/?url=',
  JD4K: 'https://fgsrg.hzqingshan.com/player/?url=',
  JD2K: 'https://fgsrg.hzqingshan.com/player/?url=',
};
let playerCfg = { html: '', t: 0 };

async function loadPlayerConfig() {
  if (playerCfg.html && Date.now() - playerCfg.t < 3600000) return playerCfg.html;
  try {
    const html = await getPage('/static/js/playerconfig.js');
    if (html && html.indexOf('player_list') >= 0) {
      playerCfg = { html: html, t: Date.now() };
      return html;
    }
  } catch (e) {}
  return playerCfg.html || '';
}

// 解析线路（腾讯/优酷/B站/蓝光2k…）的 url 是站内短码（如 co_xxx），
// 站点播放器是「解析接口 + 短码」塞进 iframe，这里照搬：拼好接口交给 App 嗅探
function parseInterfaceOf(from) {
  if (!from) return '';
  const cfg = playerCfg;
  if (cfg.html && Date.now() - cfg.t < 3600000) {
    const key = String(from).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp('"' + key + '"\\s*:\\s*\\{[^{}]{0,400}?"parse"\\s*:\\s*"([^"]*)"', 'g');
    const m = re.exec(cfg.html);
    if (m) {
      const p = String(m[1] || '').replace(/\\\//g, '/');
      return p;   // 配置里为空串 = 直连线路
    }
  }
  return PLAY_PARSE_MAP[from] || '';
}

// ---------- 解析线路（站内短码）服务端换流 ----------
// 解析线（蓝光2k/co、腾讯/优酷/B站…）的 url 是站内短码（如 co_xxx）。
// 站点播放器把「解析接口 + 短码」塞进 iframe，接口页里的 md5.js 再 POST
// mplayer.php 换出真实 m3u8。App 端走 WebView 嗅探那条路在本站解析页上拿不到流
// （实测 jsjiami 脚本 SyntaxError: Missing catch or finally after try），
// 所以这里在源里直接调接口的服务端换流，拿到 m3u8 后以 parse:0 直连给 App。
function parseTokenFrom(html) {
  if (!html) return null;
  const te = /data-te="([^"]*)"/i.exec(html);
  const bt = /data-bt="([^"]*)"/i.exec(html);
  if (!te || !te[1]) return null;
  return { token: te[1], basePath: bt ? bt[1] : '' };
}

// pbase 形如 https://zzrs.mfdyvip.com/player/?url=
// 取响应头里的某个字段（兼容对象 / 数组 / 原始文本三种形态）
function headerValue(headers, name) {
  if (!headers) return '';
  const want = String(name || '').toLowerCase();
  if (typeof headers === 'string') {
    const re = new RegExp('(?:^|\\n)\\s*' + want + '\\s*:\\s*([^\\r\\n]*)', 'i');
    const m = headers.match(re);
    return m ? String(m[1]).trim() : '';
  }
  if (Array.isArray(headers)) {
    for (let i = 0; i < headers.length; i++) {
      const v = headerValue(headers[i], name);
      if (v) return v;
    }
    return '';
  }
  if (typeof headers === 'object') {
    for (const k in headers) {
      if (k && k.toLowerCase() === want) {
        const v = headers[k];
        if (Array.isArray(v)) return v.join(', ');
        return String(v == null ? '' : v).trim();
      }
    }
  }
  return '';
}

// 手动跟随重定向，换到稳定直链。
// 背景：解析接口给的 level-1 地址（svip.kfhhw.com）只有十几秒有效期，
// 且这家 CDN 的边缘节点经常 502 / 拒绝连接，手机那边就变成 Source error。
// 顺着 Location 往下走，最后落到 titan(阿里云) 的直链（无短时效 auth_key），
// App 直接播这个就稳了。
async function followToStable(url) {
  let cur = String(url || '');
  if (!/^https?:\/\//i.test(cur)) return '';
  for (let hop = 0; hop < 4; hop++) {
    let loc = '', code = 0, body = '';
    for (let t = 0; t < 3; t++) {                    // 边缘节点不稳，重试
      try {
        const r = await req(cur, { method: 'GET', headers: { 'User-Agent': UA }, redirect: 0, timeout: TIMEOUT });
        code = (r && r.code) || 0;
        body = (r && typeof r.content === 'string') ? r.content : '';
        loc = headerValue(r && r.headers, 'location');
        if (code === 200 || (code >= 300 && code < 400 && loc)) break;
      } catch (e) {}
      loc = '';
    }
    if (code === 200) {
      if (body.indexOf('#EXTM3U') === 0) return cur;   // 已经是最终清单
      return '';
    }
    if (!loc) return '';
    cur = loc;
    if (cur.indexOf('?') < 0) continue;
    if (!/svip\.kfhhw\.com/i.test(cur)) return cur;     // 已落到稳定 CDN
  }
  return '';
}

// 已确认解析接口不认的短码前缀（如 JD-、某些 vwnet 码），
// 记下来避免每集都白等一轮接口（30 分钟后再给一次机会）
const badParseCodes = {};
const BAD_CODE_TTL = 30 * 60 * 1000;

function codePrefix(code) {
  const s = String(code || '');
  const i = s.indexOf('-');
  return i > 0 ? s.slice(0, i) : s;
}

function markBadCode(code) {
  const p = codePrefix(code);
  if (p) badParseCodes[p] = Date.now();
}

function isBadCode(code) {
  const p = codePrefix(code);
  const at = badParseCodes[p];
  if (!at) return false;
  if (Date.now() - at > BAD_CODE_TTL) { delete badParseCodes[p]; return false; }
  return true;
}

// 解析接口换流 + 校验重试：CDN 偶发 502 / auth_key 过期，重换一次更稳
async function resolveShortCode(code, pbase) {
  if (isBadCode(code)) return '';
  let last = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const url = await resolveShortCodeOnce(code, pbase);
    if (!url) return '';
    last = url;
    if (await verifyM3u8(url)) return url;     // 能取到 #EXTM3U 才算成功（顺带把 CDN 边缘预热）
  }
  return last;                                 // 校验没过也把地址给 App，让它自己再试
}

// 校验 m3u8 是否真的能取到（只看开头是不是 #EXTM3U）
async function verifyM3u8(url) {
  try {
    const resp = await req(url, { method: 'GET', headers: { 'User-Agent': UA }, timeout: TIMEOUT });
    const txt = resp && typeof resp.content === 'string' ? resp.content : '';
    return txt.indexOf('#EXTM3U') === 0;
  } catch (e) { return false; }
}

// 站点把某些线路（例如 JD2K/JD4K）的播放地址填成演示占位地址
function isDemoUrl(url) {
  const u = String(url || '').toLowerCase();
  if (!u) return true;
  return u.indexOf('/demo/') >= 0 || u.indexOf('yun.jiexicn.top') >= 0 || u.indexOf('example.com') >= 0;
}

async function resolveShortCodeOnce(code, pbase) {
  if (!code || !pbase) return '';
  const pageUrl = pbase + enc(code);
  const dir = pbase.replace(/[?#].*$/, '');          // https://xxx/player/
  try {
    // 1) 取解析页里的 token（不带 Referer 会被 302 到百度首页）
    const resp = await req(pageUrl, {
      method: 'GET',
      headers: {
        'User-Agent': UA,
        Referer: activeHost + '/',
        Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
      },
      timeout: TIMEOUT,
    });
    const html = resp && typeof resp.content === 'string' ? resp.content : '';
    const info = parseTokenFrom(html);
    if (!info) return '';
    // 2) POST mplayer.php（url + token）换真实播放地址
    let api = dir + 'mplayer.php';
    if (info.basePath) {
      const om = pbase.match(/^([A-Za-z][A-Za-z0-9+.\-]*:\/\/[^\/?#]+)/);
      if (om) {
        const bp = info.basePath.charAt(0) === '/' ? info.basePath : '/' + info.basePath;
        api = om[1] + bp + 'mplayer.php';
      }
    }
    const body = 'url=' + enc(code) + '&token=' + enc(info.token);
    const r2 = await req(api, {
      method: 'POST',
      headers: {
        'User-Agent': UA,
        Referer: pageUrl,
        'X-Requested-With': 'XMLHttpRequest',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body,
      data: body,
      timeout: TIMEOUT,
    });
    const txt = r2 && typeof r2.content === 'string' ? r2.content : '';
    if (!txt) return '';
    if (/"msg"\s*:\s*"f4"/i.test(txt)) { markBadCode(code); return ''; }   // 接口不认这类短码
    const m = /"url"\s*:\s*"([^"]+)"/i.exec(txt);
    if (!m) return '';
    const real = m[1].replace(/\\\//g, '/');
    if (!/^https?:\/\//i.test(real)) return '';
    if (isDemoUrl(real)) { markBadCode(code); return ''; }   // 解析接口给的是站点演示占位地址，不算解析成功
    // 短时效的 level-1 地址 → 跟到稳定直链再交给 App
    const stable = await followToStable(real);
    return stable || real;
  } catch (e) {}
  return '';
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
  if (extra && extra.msg) out.msg = extra.msg;   // 降级提示等（App 会在播放页提示）
  return JSON.stringify(out);
}

// 播放页 → 真实可播地址（直连 m3u8 或解析短码换流）；拿不到返回 ''
async function resolvePlayTarget(playPath) {
  const html = await getPage(playPath);
  if (!html) return '';
  const data = parsePlayerJson(html);
  if (data && data.url) {
    const real = decodePlayUrl(data.url, data.encrypt);
    if (real) {
      if (/^https?:\/\//i.test(real)) return isDemoUrl(real) ? '' : real;
      await loadPlayerConfig();
      const pbase = parseInterfaceOf(data.from);
      if (pbase) {
        const resolved = await resolveShortCode(real, pbase);
        if (resolved) return resolved;
      }
    }
  }
  const m3 = findM3u8(html);
  if (m3 && !isDemoUrl(m3)) return m3;
  return '';
}

// 线路放不出来时的降级：换同一部剧的其它线路播同一集
// （源站把 JD2K/JD4K 交给 fgsrg.hzqingshan.com，但该接口对 JD 短码一律返回 f4，
//   这两条线在站点自己网页上也放不出来；此时改用同集的 co/自营线路保证能看）
async function fallbackSameEpisode(path, flag) {
  try {
    const pm = String(path || '').match(/\/play\/(\d+)-(\d+)-(\d+)\.html/);
    if (!pm) return '';
    const vid = pm[1], curSid = pm[2], nid = pm[3];
    const html = await getPage('/detail/' + vid + '.html');
    if (!html) return '';
    const lines = parseLines(html);
    const froms = String(lines.from || '').split('$$$');
    const urls = String(lines.url || '').split('$$$');
    // 候选顺序：co（蓝光2k）优先，其次其它线路
    const order = [];
    for (let i = 0; i < froms.length; i++) if (/^co$/i.test(froms[i])) order.push(i);
    for (let i = 0; i < froms.length; i++) if (!/^co$/i.test(froms[i])) order.push(i);
    for (let oi = 0; oi < order.length; oi++) {
      const i = order[oi];
      const eps = String(urls[i] || '').split('#');
      let target = '', targetSid = '';
      for (let e = 0; e < eps.length; e++) {
        const epUrl = (eps[e].split('$')[1] || '');
        const em = epUrl.match(/\/play\/(\d+)-(\d+)-(\d+)\.html/);
        if (em && em[3] === nid) { target = epUrl; targetSid = em[2]; break; }
      }
      if (!target && eps.length) {                       // 集号对不上就按序号对齐
        const idx = Math.max(0, parseInt(nid, 10) - 1);
        const p2 = (eps[idx] || '').split('$');
        if (p2[1]) {
          target = p2[1];
          const em2 = p2[1].match(/\/play\/(\d+)-(\d+)-(\d+)\.html/);
          if (em2) targetSid = em2[2];
        }
      }
      if (!target) continue;
      if (targetSid && targetSid === curSid) continue;   // 就是当前线路本身，换了也没用
      const real = await resolvePlayTarget(target);
      if (real) return { url: real, from: froms[i] };
    }
    return '';
  } catch (e) { return ''; }
}

async function play(flag, id) {
  try {
    let raw = id;
    if (Array.isArray(raw)) raw = raw.length ? raw[0] : '';
    raw = String(raw == null ? '' : raw).trim();
    if (!raw) return playResult('', { msg: '缺少播放地址' });
    let path = raw;
    if (/^https?:\/\//i.test(raw)) path = pathWithQuery(String(raw).split('#')[0]);
    if (!path) return playResult('', { msg: '播放地址为空' });
    if (SITE.play_pass_page) return playResult(activeHost + path, { sniff: true });
    const html = await getPage(path);
    if (!html) return playResult('', { msg: '播放页获取失败' });
    const data = parsePlayerJson(html);
    if (data && data.url) {
      const real = decodePlayUrl(data.url, data.encrypt);
      if (real) {
        if (/^https?:\/\//i.test(real)) {
          if (!isDemoUrl(real)) return playResult(real);   // 直连线路：url 就是 m3u8
        } else {
          // 解析线路：站内短码（co_xxx / JD-xxx）——服务端换流成真实 m3u8 后直连（parse:0）
          await loadPlayerConfig();
          const pbase = parseInterfaceOf(data.from);
          if (pbase) {
            const resolved = await resolveShortCode(real, pbase);
            if (resolved) return playResult(resolved);
          }
        }
      }
    }
    // 这条线换不出流（源站解析接口对该短码失效）→ 换同集其它线路
    const fb = await fallbackSameEpisode(path, flag);
    if (fb && fb.url) {
      return playResult(fb.url, { msg: '原线路（' + (flag || '') + '）源站解析失效，已切换「' + fb.from + '」同集' });
    }
    // player_aaaa 只有 flag/encrypt/link（没有 url），真正的 m3u8 在页面里另一个 JSON 变量中
    const m3u8 = findM3u8(html);
    if (m3u8 && !isDemoUrl(m3u8)) return playResult(m3u8);
    if (SITE.play_fixed) return playResult(SITE.play_fixed);
    if (SITE.re.play_url) {          // 站点自带直链变量（如 var now = "https://.../play/xxx"）
      const pu = html.match(SITE.re.play_url);
      if (pu && pu[1]) return playResult(pu[1]);
    }
    const b64m = html.match(/base64decode\s*\(\s*["']([A-Za-z0-9+/=]{8,})["']\s*\)/i);
    if (b64m) {
      const dec = b64Decode(b64m[1]);
      if (dec && /^https?:/i.test(dec) && !isDemoUrl(dec)) return playResult(dec);
    }
    const direct = parseDirectPlay(html);
    if (direct) return playResult(direct.url, { sniff: !!direct.sniff });
    if (SITE.play_flow === 'macplay') {
      const real = await resolveMacPlay(html);
      if (real && !isDemoUrl(real)) return playResult(real);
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
    // 分类页也被验证码拦截 → 只用首页（含各分类区块）建本地索引
    const seen = {};
    for (const h of pages) {
      const cards = parseHomeCards(h);
      const vs = cards.length ? cards : parseVods(h);
      for (const v of vs) if (!seen[v.vod_id]) { seen[v.vod_id] = true; items.push(v); }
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