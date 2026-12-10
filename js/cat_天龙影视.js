/*
 * App 端 cat 源（QuickJS 契约）——天龙影视
 * 由 /home/spider/py/天龙影视.py 转换而来，生成时间 2026-11-30 14:52
 *
 * 站点：https://www.82mao.com
 * 类型：影视（[视]）
 * v1.3.0（2026-12-07）：修复分类路由改版、Cookie 挑战、列表误解析推荐块。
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
  "name": "天龙影视",
  "version": "v1.3.0",
  "hosts": [
    "https://www.82mao.com",
    "https://m.82mao.com",
    "https://www.121mao.com",
    "https://www.123mao.com"
  ],
  "classes": [
    {
      "type_id": "17",
      "type_name": "电影"
    },
    {
      "type_id": "18",
      "type_name": "电视剧"
    },
    {
      "type_id": "20",
      "type_name": "综艺"
    },
    {
      "type_id": "48",
      "type_name": "动漫"
    },
    {
      "type_id": "53",
      "type_name": "短剧"
    }
  ],
  "urls": {
    "list": "/List1/{tid}.html",
    "list_p": "/List/{tid}--------{pg}---.html",
    "search": "/Search/-------------.html?wd={kw}",
    "detail": "/Movie/{id}.html"
  },
  "paging": "server",
  "play_data": "player_data",
  "play_flow": "cs2",
  "re": {
    "detail_href": "/Movie/\\d+\\.html",
    "detail_id": "Movie/([\\d]+)\\.html",
    "episode": "<a[^>]+href=[\"'](/Play/[\\d]+-[\\d]+-\\d+\\.html)[\"'][^>]*>\\s*(?:<[^>]+>\\s*)*([^<]{1,25})",
    "title": "<h1[^>]*>([^<]{1,60})</h1>"
  }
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
const categoryPageIds = {};       // 按分类/页码记住已出现的影片，用于过滤站点相邻页重复
const cookieJar = {};             // 按域名保存 Cookie（App 的 req 没有 CookieJar）

function cookieKey(url) {
  const u = splitUrl(url);
  return String(u.host || '').toLowerCase();
}

function cookieHeader(url) {
  const key = cookieKey(url);
  const jar = cookieJar[key] || {};
  const parts = [];
  for (const name in jar) {
    if (Object.prototype.hasOwnProperty.call(jar, name)) parts.push(name + '=' + jar[name]);
  }
  return parts.join('; ');
}

function saveCookies(headers, url) {
  if (!headers) return;
  let raw = null;
  try {
    for (const k in headers) {
      if (k && String(k).toLowerCase() === 'set-cookie') { raw = headers[k]; break; }
    }
  } catch (e) { return; }
  if (!raw) return;
  const list = Array.isArray(raw) ? raw : [raw];
  const key = cookieKey(url);
  if (!cookieJar[key]) cookieJar[key] = {};
  for (let i = 0; i < list.length; i++) {
    const line = String(list[i] || '');
    const first = line.split(';')[0];
    const p = first.indexOf('=');
    if (p <= 0) continue;
    const name = first.slice(0, p).trim();
    const value = first.slice(p + 1).trim();
    if (!name) continue;
    if (!value || /expires=thu,\s*01\s+jan\s+1970/i.test(line)) delete cookieJar[key][name];
    else cookieJar[key][name] = value;
  }
}

function siteHeaders(url) {
  const headers = {
    'User-Agent': UA,
    Referer: originOf(url),
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9',
  };
  const cookies = cookieHeader(url);
  if (cookies) headers.Cookie = cookies;
  return headers;
}

async function httpGet(url) {
  for (let attempt = 0; attempt < RETRY; attempt++) {
    try {
      const resp = await req(url, { method: 'GET', headers: siteHeaders(url), timeout: TIMEOUT });
      if (resp && resp.headers) saveCookies(resp.headers, url);
      const code = Number(resp && resp.code);
      const body = resp && typeof resp.content === 'string' ? resp.content : '';
      if (code >= 200 && code < 300 && body) return body;
      // 首次 403 会下发挑战 Cookie；带 Cookie 重发同一路径即可通过。
      if (code === 403) continue;
      // 404 是路由不存在，重试同一域名没有意义，交给 getPage 换备用域名。
      if (code === 404) break;
      if (!Number.isFinite(code) || code === 0 || code >= 500) continue;
      break;
    } catch (e) {
      if (attempt + 1 >= RETRY) break;
    }
  }
  return '';
}

function httpGetSync(url) {                     // play 用：不落缓存，失败立刻换域名
  return httpGet(url);
}

async function getPage(pathOrUrl) {
  const isFull = /^https?:\/\//i.test(pathOrUrl);
  const rel = pathOrUrl.charAt(0) === '/' ? pathOrUrl : '/' + pathOrUrl;   // 路径必须以 / 开头
  if (isFull) return httpGet(pathOrUrl);
  let url = activeHost + rel;
  const hit = pageCache[url];
  if (hit && Date.now() - hit.t < INDEX_TTL) return hit.html;
  let html = '';
  const hosts = [activeHost];
  for (let i = 0; i < SITE.hosts.length; i++) if (SITE.hosts[i] !== activeHost) hosts.push(SITE.hosts[i]);
  for (let h = 0; h < hosts.length; h++) {
    const body = await httpGet(hosts[h] + rel);
    if (body) { html = body; activeHost = hosts[h]; url = hosts[h] + rel; break; }
  }
  if (html) pageCache[url] = { t: Date.now(), html: html };
  return html;
}

/* ------------------------------- 解析层 ------------------------------- */

/* v1.3.0：分类页专用解析。
 * 站点同时有两套模板：
 *   - 移动端：<ul id="movielist"><li><a class="list-item">...<h3>片名</h3>...</a></li></ul>
 *   - PC 端：<div class="mvlist"><ul><li>...class="vodlist_thumb|mvname"...</li></ul></div>
 * PC 页顶部还有“频道推荐”块，同样包含 /Movie/*.html；通用整页扫描会先收推荐块，
 * 导致分类无封面、翻页重复或影片与分类对不上。这里只收真正的分页列表。 */
function parseCategoryVods(html) {
  const out = [];
  const seen = {};
  if (!html) return out;
  const blocks = [];

  const mobile = html.match(/<ul\b[^>]*\bid=["']movielist["'][^>]*>([\s\S]*?)<\/ul>/i);
  if (mobile && mobile[1]) {
    const liRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
    let lm;
    while ((lm = liRe.exec(mobile[1])) !== null) blocks.push(lm[1]);
  }

  // PC 模板用 vodlist_thumb / mvname 标识真列表；推荐块没有这两个类。
  const liRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
  let m;
  while ((m = liRe.exec(html)) !== null) {
    const block = m[1];
    if (/class=["'][^"']*(?:vodlist_thumb|mvname)[^"']*["']/i.test(block)) blocks.push(block);
  }

  // 移动端若改了 id，仍可从 list-item + h3 结构兜底。
  if (!blocks.length) {
    const fallbackRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
    while ((m = fallbackRe.exec(html)) !== null) {
      if (/class=["'][^"']*list-item[^"']*["']/i.test(m[1]) && /<h3\b/i.test(m[1])) blocks.push(m[1]);
    }
  }

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const hrefM = block.match(/href=["']([^"']*\/Movie\/(\d+)\.html(?:\?[^"']*)?)["']/i);
    if (!hrefM) continue;
    const id = hrefM[2];
    if (!id || seen[id]) continue;

    let name = '';
    const mv = block.match(/<a\b([^>]*\bclass=["'][^"']*\bmvname\b[^"']*["'][^>]*)>([\s\S]*?)<\/a>/i);
    if (mv) name = cleanTitle(mv[2]);
    if (!name) {
      const h3 = block.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i);
      if (h3) name = cleanTitle(h3[1]);
    }
    if (!name) {
      const tags = block.match(/<a\b[^>]*>/gi) || [];
      for (let j = 0; j < tags.length; j++) {
        const tm = tags[j].match(/\btitle=["']([^"']{1,120})["']/i);
        if (tm && tm[1]) { name = cleanTitle(tm[1]); break; }
      }
    }
    if (!name) continue;

    let pic = '';
    const tags = block.match(/<a\b[^>]*>/gi) || [];
    for (let j = 0; j < tags.length && !pic; j++) {
      if (!/class=["'][^"']*\bvodlist_thumb\b[^"']*["']/i.test(tags[j])) continue;
      const pm = tags[j].match(/\b(?:data-original|data-src|src)=["']([^"']+)["']/i);
      if (pm && usableUrl(pm[1])) pic = decodeEntities(resolveUrl(activeHost + '/', pm[1]));
    }
    if (!pic) {
      const imgs = block.match(/<img\b[^>]*>/gi) || [];
      for (let j = 0; j < imgs.length && !pic; j++) {
        if (/template\//i.test(imgs[j])) continue;
        const pm = imgs[j].match(/\b(?:data-original|data-src|src)=["']([^"']+)["']/i);
        if (pm && usableUrl(pm[1])) pic = decodeEntities(resolveUrl(activeHost + '/', pm[1]));
      }
    }

    let remark = '';
    const rm = block.match(/状态：\s*(?:<\/label>\s*)?(?:<span[^>]*>)?([^<]{1,30})/i);
    if (rm) remark = stripTags(rm[1]).trim();

    seen[id] = true;
    out.push({ vod_id: id, vod_name: name, vod_pic: pic, vod_remarks: remark });
  }
  return out;
}

function parsePageCount(html) {
  if (!html) return 1;
  const re = /\/List\/\d+-+\s*(\d+)\s*---\.html/g;
  let m;
  let max = 1;
  while ((m = re.exec(html)) !== null) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return max;
}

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
      .replace('{host}', activeHost)
      .replace('{id}', sid)
      .replace('{ep}', encodeURIComponent(rv))
      .replace('{n}', String(i + 1));
    eps.push({ nid: i + 1, name: nm, href: url });
  }
  const one = { from: SITE.ep_from || '线路1', url: eps.map(function (e) { return e.name + '$' + e.href; }).join('#') };
  return orderLines([one.from], [one.url]);
}

/* v1.3.0：站点现版剧集表解析。
 * PC：<div class="mtop">线路名<div class="list playlist">…OpenWindow3('/Play/…')…</div>
 * 移动端：<div class="series">线路名…<ul id="zongyilist">…/Play/…</ul>
 * 新播放地址为 /Play/{线路}-{影片}-{集号}-{源}.html，共四段。 */
function parseSiteLines(html) {
  if (!html) return null;
  const groups = {};
  const order = [];
  const seen = {};

  function ensureLine(key, label) {
    const k = String(key || label || ('line' + (order.length + 1)));
    if (!groups[k]) { groups[k] = { label: String(label || k), eps: [] }; order.push(k); }
    else if (label && groups[k].label === k) groups[k].label = String(label);
    return k;
  }

  function addLinks(body, label, fallbackKey) {
    if (!body) return;
    const re = /\/Play\/(\d+)-(\d+)-(\d+)-(\d+)\.html/gi;
    let m;
    while ((m = re.exec(body)) !== null) {
      const href = m[0];
      const key = ensureLine(fallbackKey, label);
      const epNo = Number(m[3]) || (groups[key].eps.length + 1);
      if (seen[href]) continue;
      seen[href] = true;
      const tag = href + '_' + epNo;
      const tagStart = body.lastIndexOf('<a', m.index);
      const tagEnd = body.indexOf('>', m.index);
      const openTag = tagStart >= 0 && tagEnd > tagStart ? body.slice(tagStart, tagEnd + 1) : '';
      const closeAt = body.indexOf('</a>', tagEnd);
      const inner = tagEnd > 0 ? body.slice(tagEnd + 1, closeAt > 0 ? closeAt : tagEnd + 200) : '';
      const titleM = openTag.match(/\btitle=["']([^"']{1,60})["']/i);
      let name = titleM && titleM[1] ? cleanTitle(titleM[1]) : cleanTitle(inner);
      if (!name || isGenericLabel(name)) name = '第' + epNo + '集';
      groups[key].eps.push({ no: epNo, name: name, href: resolveUrl(activeHost + '/', href), tag: tag });
    }
  }

  // PC 模板：线路块 + playlist 剧集块。
  const pcRe = /<div class=["']mtop["'][^>]*>([\s\S]*?)<div class=["']list playlist["'][^>]*>([\s\S]*?)<\/div>/gi;
  let m;
  while ((m = pcRe.exec(html)) !== null) {
    const head = stripTags(m[1] || '');
    const lm = head.match(/极速\s*(\d+)/);
    const label = lm ? '极速' + lm[1] : '';
    addLinks(m[2] || '', label, lm ? lm[1] : ('pc' + (order.length + 1)));
  }

  // 移动端模板：每个 series 对应一条线路。
  const mobileRe = /<div class=["']series["'][^>]*>([\s\S]*?)(?=<div class=["']series["']|$)/gi;
  while ((m = mobileRe.exec(html)) !== null) {
    const block = m[1] || '';
    const lm = stripTags(block).match(/极速\s*(\d+)/);
    const label = lm ? '极速' + lm[1] : '';
    addLinks(block, label, lm ? lm[1] : ('m' + (order.length + 1)));
  }

  if (!order.length) return null;
  const from = [];
  const urls = [];
  for (let i = 0; i < order.length; i++) {
    const line = groups[order[i]];
    if (!line.eps.length) continue;
    line.eps.sort(function (a, b) { return a.no - b.no; });
    const eps = [];
    for (let j = 0; j < line.eps.length; j++) eps.push(line.eps[j].name + '$' + line.eps[j].href);
    from.push(line.label);
    urls.push(eps.join('#'));
  }
  if (!urls.length) return null;
  return { from: from.join('$$$'), url: urls.join('$$$') };
}

function parseLines(html) {
  if (!html) return { from: '默认', url: '' };
  const siteLines = parseSiteLines(html);
  if (siteLines) return siteLines;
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

function parseDetail(html) {
  const vod = { vod_id: '', vod_name: '', vod_pic: '', vod_remarks: '', vod_content: '' };
  let m = SITE.re.title ? html.match(SITE.re.title) : null;
  if (m) {
    const raw = String(m[1] || '');
    const noSpan = raw.replace(/<span[^>]*>[\s\S]*?<\/span>/gi, '');   // 去掉年份/评分标签
    vod.vod_name = (cleanTitle(noSpan) || cleanTitle(raw)).replace(/\s*[-\u50c0|].*$/, '').trim();
  }
  if (!vod.vod_name) {
    const t = html.match(/<title>([^<]{1,120})/);
    if (t) {
      const book = t[1].match(/《([^》]{1,80})》/);
      vod.vod_name = book ? cleanTitle(book[1]) : cleanTitle(t[1]).replace(/\s*[-\u50c0|].*$/, '').trim();
    }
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
  out = out.replace(/,\s*}/g, '}').replace(/,\s*]/g, ']');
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

// 站点播放器换流：player_data -> /cs2/?id=… -> /cs2/url.php -> AES-CBC 解密直链
function aesDecryptCbc(b64, key, iv) {
  if (!b64 || !key || !iv || typeof aesX !== 'function') return '';
  const modes = ['AES/CBC/PKCS5', 'AES/CBC/PKCS7', 'AES/CBC'];
  for (let i = 0; i < modes.length; i++) {
    try {
      const out = aesX(modes[i], false, String(b64), true, String(key), String(iv), false);
      if (out) return String(out);
    } catch (e) {}
  }
  return '';
}

async function resolveCs2Play(html) {
  try {
    const data = parsePlayerJson(html, 'player_data');
    if (!data || !data.url) return '';
    const path = String(data.playurltou || '') + String(data.playurlwjj || '') + String(data.url);
    const cs2Url = resolveUrl(activeHost + '/', path);
    const cs2Html = await getPage(cs2Url);
    if (!cs2Html) return '';
    const cfg = parsePlayerJson(cs2Html, 'var config =');
    if (!cfg || !cfg.url || !cfg.time || !cfg.key) return '';
    const dm = cs2Html.match(/var\s+dmkey\s*=\s*["']([^"']{16,64})["']/i);
    if (!dm) return '';

    const apiUrl = originOf(cs2Url) + '/cs2/url.php?id=' + enc(cfg.url) + '&time=' + enc(cfg.time) + '&key=' + enc(cfg.key);
    const headers = siteHeaders(apiUrl);
    headers.Referer = cs2Url;
    headers['X-Requested-With'] = 'XMLHttpRequest';
    const resp = await req(apiUrl, {
      method: 'GET',
      headers: headers,
      timeout: TIMEOUT,
    });
    const text = resp && typeof resp.content === 'string' ? resp.content : '';
    if (!text) return '';
    let result = {};
    try { result = JSON.parse(text) || {}; } catch (e) { result = {}; }
    let media = String(result.url || result.url2 || '').replace(/\\\//g, '/');
    if (!media) return '';
    if (!/^https?:\/\//i.test(media)) {
      const dmkey = dm[1];
      media = aesDecryptCbc(media, dmkey.slice(0, 16), dmkey.slice(16, 32));
    }
    if (!media) return '';
    if (media.indexOf('//') === 0) media = 'https:' + media;
    else if (media.charAt(0) === '/') media = originOf(cs2Url) + media;
    return /^https?:\/\//i.test(media) ? media : '';
  } catch (e) {
    return '';
  }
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

const DIAG_ID = '__tl_diag__';

function log(message) {
  try { console.log('[天龙影视] ' + message); } catch (e) {}
}

function diagnosticList(reason) {
  return [{
    vod_id: DIAG_ID,
    vod_name: '天龙影视：分类暂时取不到数据',
    vod_pic: '',
    vod_remarks: '点开查看原因',
    vod_content: String(reason || '站点请求失败'),
    vod_play_from: '提示',
    vod_play_url: ''
  }];
}

function init(cfg) {
  for (const k in pageCache) if (Object.prototype.hasOwnProperty.call(pageCache, k)) delete pageCache[k];
  for (const k in categoryPageIds) if (Object.prototype.hasOwnProperty.call(categoryPageIds, k)) delete categoryPageIds[k];
  for (const k in cookieJar) if (Object.prototype.hasOwnProperty.call(cookieJar, k)) delete cookieJar[k];
  log(SITE.version + ' init');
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

function resolveTypeId(tid) {
  const raw = String(tid == null ? '' : tid).trim();
  if (!raw) return raw;
  for (let i = 0; i < SITE.classes.length; i++) if (SITE.classes[i].type_id === raw) return raw;
  const norm = raw.replace(/[\s　]/g, '');
  for (let i = 0; i < SITE.classes.length; i++) {
    if (String(SITE.classes[i].type_name || '').replace(/[\s　]/g, '') === norm) return SITE.classes[i].type_id;
  }
  // 数字既可能是站内真实子分类 id，不能擅自当成“第几个分类”改写。
  return raw;
}

function listUrl(tid, pg) {
  const p = pageOf(pg);
  const off = Number(SITE.pg_offset || 0);
  const typeId = enc(resolveTypeId(tid));
  if (SITE.paging === 'local') return SITE.urls.list.replace('{tid}', typeId).replace('{pg}', String(p + off));
  if (p <= 1) return SITE.urls.list.replace('{tid}', typeId).replace('{pg}', String(1 + off));
  if (SITE.urls.list_p) return SITE.urls.list_p.replace('{tid}', typeId).replace('{pg}', String(p + off));
  return SITE.urls.list.replace('{tid}', typeId).replace('{pg}', String(p + off));
}

async function category(tid, pg, filter, extend) {
  const page = pageOf(pg);
  try {
    const typeId = resolveTypeId(tid);
    const path = listUrl(typeId, page);
    const html = await getPage(path);
    let items = parseCategoryVods(html);
    // 站点会让相邻页重复若干影片；只过滤上一页重复项，不做全局去重。
    if (!categoryPageIds[typeId]) categoryPageIds[typeId] = {};
    const prevIds = categoryPageIds[typeId][page - 1] || {};
    if (page > 1) items = items.filter(function (v) { return !prevIds[v.vod_id]; });
    const currentIds = {};
    for (let i = 0; i < items.length; i++) currentIds[items[i].vod_id] = true;
    categoryPageIds[typeId][page] = currentIds;
    if (!items.length) {
      const reason = '分类 ' + typeId + ' 第 ' + page + ' 页请求成功但未解析到影片；站点可能再次改版（请求路径：' + path + '）';
      log(reason);
      return JSON.stringify({ page: page, pagecount: 1, limit: PAGE_SIZE, total: 0, list: diagnosticList(reason) });
    }
    if (page === 1 && items[0]) {
      const remark = String(items[0].vod_remarks || '');
      items[0].vod_remarks = (remark ? remark + ' · ' : '') + SITE.version;
    }
    const pageCount = Math.max(page, parsePageCount(html));
    const total = pageCount * 12;
    return JSON.stringify({ page: page, pagecount: pageCount, limit: items.length, total: total, list: items });
  } catch (e) {
    const reason = '分类请求异常：' + String(e && e.message ? e.message : e);
    log(reason);
    return JSON.stringify({ page: page, pagecount: 1, limit: PAGE_SIZE, total: 0, list: diagnosticList(reason) });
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
    if (String(id == null ? '' : id) === DIAG_ID) {
      return JSON.stringify({ list: diagnosticList('上一次分类请求失败，站点当时没有返回可解析的影片列表。') });
    }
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
    vod.vod_play_from = lines.from;
    vod.vod_play_url = lines.url;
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
    let path = raw;
    if (/^https?:\/\//i.test(raw)) path = pathWithQuery(String(raw).split('#')[0]);
    if (!path) return playResult('', { msg: '播放地址为空' });
    if (SITE.play_pass_page) return playResult(activeHost + path, { sniff: true });
    const html = await getPage(path);
    if (!html) return playResult('', { msg: '播放页获取失败' });
    if (SITE.play_flow === 'cs2') {
      const real = await resolveCs2Play(html);
      if (real) return playResult(real);
    }
    const data = parsePlayerJson(html);
    if (data && data.url) {
      const real = decodePlayUrl(data.url, data.encrypt);
      if (real && /^https?:\/\//i.test(real)) return playResult(real);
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