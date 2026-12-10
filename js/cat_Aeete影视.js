/*
 * App 端 cat 源（QuickJS 契约）——Aeete影视
 * 站点：https://www.aeete.com / https://au325.com（发布页 https://auete.asia）
 * 版本：v2.0  2026-12-06
 * 关键点：
 *   - 分类走 /list/?{tid}.html + /list/?{tid}-{pg}.html（每页 20 条，Movie 892 页），
 *     子分类走 /{Type}/{sub}/index.html + index{pg}.html（78 页起）
 *   - 详情页 #player_list 块，每块一条线路（块头含「云播I线/云播J线」），集链接 /play-sid-nid.html
 *   - 播放页 var now=base64decode("...") → 直链 m3u8（两条线路：I线 可直链+首片 200，J线 主清单）
 *   - 搜索：/search.php 强制图形验证码 → 本地索引兜底（RSS /xml/rss.xml 1000 条 + 各分类首页 4 页）
 *   - 契约：六路由均返回 JSON 字符串，无 Web API，播放头只给 UA，带 format
 */

const SITE = {
  name: "Aeete影视",
  hosts: ["https://www.aeete.com", "https://au325.com"],
  types: [
    { id: "1", name: "电影", path: "Movie" },
    { id: "2", name: "电视剧", path: "Tv" },
    { id: "3", name: "综艺", path: "Zy" },
    { id: "4", name: "动漫", path: "Dm" },
    { id: "24", name: "其他", path: "qita" }
  ],
  subs: {
    "1": [["xjp", "喜剧片"], ["dzp", "动作片"], ["aqp", "爱情片"], ["khp", "科幻片"], ["kbp", "恐怖片"], ["jsp", "惊悚片"], ["zzp", "战争片"], ["jqp", "剧情片"]],
    "2": [["oumei", "美剧"], ["hanju", "韩剧"], ["riju", "日剧"], ["yataiju", "泰剧"], ["wangju", "网剧"], ["taiju", "台剧"], ["neidi", "国产"], ["tvbgj", "港剧"], ["yingju", "英剧"], ["waiju", "外剧"], ["weiduanju", "微短剧"]],
    "3": [["guozong", "国综"], ["hanzong", "韩综"], ["meizong", "美综"]],
    "4": [["donghua", "动画"], ["riman", "日漫"], ["guoman", "国漫"], ["meiman", "美漫"]],
    "24": [["wlp", "网大电影"], ["laodianying", "国产老电影"]]
  }
};

const UA = "Mozilla/5.0 (Linux; Android 13; SM-S9080) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";
const VERSION = "v2.0";
const TIMEOUT = 20000;
const PAGE_SIZE = 20;
const CACHE_TTL = 5 * 60 * 1000;
const PLAY_CACHE_TTL = 60 * 1000;
const INDEX_TTL = 30 * 60 * 1000;

var activeHost = SITE.hosts[0];
var pageCache = {};
var playCache = {};
var searchIndex = {};
var indexAt = 0;
var indexBusy = false;

/* ============================ 纯 JS URL / 编码工具 ============================ */
function splitUrl(raw) {
  var s = String(raw == null ? "" : raw).trim();
  var m = s.match(/^([A-Za-z][A-Za-z0-9+.\-]*):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/);
  if (m) return { scheme: m[1], host: m[2], path: m[3] || "", query: m[4] || "", hash: m[5] || "" };
  var p = s.match(/^\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/);
  if (p) return { scheme: "", host: p[1], path: p[2] || "", query: p[3] || "", hash: p[4] || "" };
  var r = s.match(/^([^?#]*)(\?[^#]*)?(#.*)?$/);
  return { scheme: "", host: "", path: r[1] || "", query: r[2] || "", hash: r[3] || "" };
}
function normalizePath(path) {
  var p = String(path || ""); var absolute = p.charAt(0) === "/";
  var trailing = p.length > 1 && p.charAt(p.length - 1) === "/";
  var parts = p.split("/"); var out = [];
  for (var i = 0; i < parts.length; i++) { var seg = parts[i]; if (seg === "" || seg === ".") continue; if (seg === "..") { if (out.length) out.pop(); continue; } out.push(seg); }
  var res = out.join("/"); if (absolute) res = "/" + res; if (trailing && res.charAt(res.length - 1) !== "/") res += "/";
  return res || (absolute ? "/" : "");
}
function resolveUrl(base, rel) {
  var s = String(rel == null ? "" : rel).trim(); if (!s) return String(base || ""); if (/^data:/i.test(s)) return "";
  var r = splitUrl(s); if (r.scheme) return decodeEntities(s);
  var b = splitUrl(base); var scheme = b.scheme || "https"; var host = r.host || b.host;
  if (!host) return s; var path = r.path || "";
  if (!r.host) { if (path === "" && (r.query || r.hash)) path = b.path || "/";
    else { if (path.charAt(0) !== "/") { var bp = b.path || "/"; var cut = bp.lastIndexOf("/"); path = (cut >= 0 ? bp.slice(0, cut + 1) : "/") + path; } path = normalizePath(path); }
  }
  return scheme + "://" + host + path + (r.query || "") + (r.hash || "");
}
function originOf(url) { var u = splitUrl(url); return u.host ? (u.scheme || "https") + "://" + u.host + "/" : ""; }
function pathWithQuery(url) { var u = splitUrl(url); return u.host ? u.path + (u.query || "") : String(url || ""); }
function decodeEntities(s) {
  var t = String(s == null ? "" : s); t = t.replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"').replace(/&#0?39;/g, "'").replace(/&apos;/gi, "'").replace(/&nbsp;/gi, " "); return t;
}
function stripTags(html) {
  var t = String(html == null ? "" : html).replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<[^>]+>/g, " ").replace(/[\t\r\n]+/g, " ");
  for (var i = 0; i < 3; i++) { var d = decodeEntities(t); if (d === t) break; t = d; } return t.replace(/\s{2,}/g, " ").trim();
}
function usableUrl(v) { var s = String(v == null ? "" : v).trim(); if (!s) return false; if (/^data:/i.test(s)) return false; return /^https?:\/\//i.test(s) || /^\/\//.test(s) || (s.charAt(0) === "/" && s.charAt(1) !== "/"); }
function pageOf(value) { var n = parseInt(value, 10); return (isFinite(n) && n > 0) ? n : 1; }
function enc(value) { return encodeURIComponent(String(value == null ? "" : value)); }

/* latin1 → utf8（harness 兼容） */
function bytesToUtf8(str) {
  var bytes = []; for (var i = 0; i < str.length; i++) bytes.push(str.charCodeAt(i) & 0xff);
  var out = ""; for (var i = 0; i < bytes.length;) { var b = bytes[i++]; if (b < 0x80) { out += String.fromCharCode(b); continue; }
    var n = (b >> 5) === 0x6 ? 2 : (b >> 4) === 0xE ? 3 : (b >> 3) === 0x1E ? 4 : 0;
    if (n === 0 || i + n - 1 > bytes.length) { out += String.fromCharCode(0xFFFD); continue; }
    var code = b & ((1 << (8 - n)) - 1); var ok = true;
    for (var j = 1; j < n; j++) { var cont = bytes[i++]; if ((cont >> 6) !== 2) { ok = false; break; } code = (code << 6) | (cont & 0x3F); }
    if (!ok) { out += String.fromCharCode(0xFFFD); continue; }
    if (code > 0xFFFF) { code -= 0x10000; out += String.fromCharCode(0xD800 | (code >> 10), 0xDC00 | (code & 0x3FF)); }
    else { out += String.fromCharCode(code); }
  } return out;
}
function maybeDecodeUtf8(html) {
  if (!html) return html;
  for (var i = 0; i < html.length; i++) if (html.charCodeAt(i) > 255) return html;
  return bytesToUtf8(html);
}

/* ============================ 请求层 ============================ */
function reqHeaders(url) { return { "User-Agent": UA, Referer: originOf(url), Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "Accept-Language": "zh-CN,zh;q=0.9" }; }
function httpGet(url, options) {
  var useCache = options && options.cache !== false;
  var isPlay = options && options.play;
  var ttl = isPlay ? PLAY_CACHE_TTL : CACHE_TTL;
  var cache = isPlay ? playCache : pageCache;
  if (useCache) { var hit = cache[url]; if (hit && Date.now() - hit.t < ttl) return Promise.resolve(hit.html); }
  var hosts = [activeHost]; for (var i = 0; i < SITE.hosts.length; i++) if (SITE.hosts[i] !== activeHost) hosts.push(SITE.hosts[i]);
  return new Promise(function (resolve) {
    var done = false; var remaining = hosts.length;
    function finish(html, host) { if (done) return; done = true; if (html) activeHost = host; if (html && useCache) cache[url] = { t: Date.now(), html: html }; resolve(html || ""); }
    hosts.forEach(function (h) {
      var full = /^https?:\/\//i.test(url) ? url : h + url;
      try {
        var prom;
        if (typeof _http === "function") {
          prom = new Promise(function (r) {
            var timer = setTimeout(function () { r({ code: "", content: "", headers: {} }); }, TIMEOUT + 500);
            _http(full, { method: "GET", headers: reqHeaders(full), timeout: TIMEOUT, complete: function (res) { clearTimeout(timer); r(res); } });
          });
        } else { prom = Promise.resolve(req(full, { method: "GET", headers: reqHeaders(full), timeout: TIMEOUT })); }
        prom.then(function (resp) {
          var content = (resp && resp.content) ? resp.content : "";
          content = maybeDecodeUtf8(content);
          if (content && content.length > 500) finish(content, h);
          else { remaining--; if (remaining === 0) finish("", ""); }
        })["catch"](function () { remaining--; if (remaining === 0) finish("", ""); });
      } catch (e) { remaining--; if (remaining === 0) finish("", ""); }
    });
  });
}

/* ============================ 解析层 ============================ */
function cleanTitle(s) {
  var t = stripTags(String(s == null ? "" : s));
  t = t.replace(/[\s\u3000|｜\-—_、,，]+$/g, "");
  t = t.replace(/(免费在线观看全集|在线免费观看|免费观看全集|完整版免费在线观看|完整版在线观看|高清在线观看|免费观看|在线观看|高清在线|免费看高清|免费看|完整版)$/g, "");
  return t.replace(/[\s\u3000|｜\-—_、,，]+$/g, "");
}
function typePath(tid) {
  for (var i = 0; i < SITE.types.length; i++) if (SITE.types[i].id === tid) return SITE.types[i].path;
  return "Movie";
}
function normTid(tid) {
  var s = String(tid == null ? "" : tid).trim(); if (!s) return "1";
  var low = s.toLowerCase();
  var map = { "movie": "1", "电影": "1", "1": "1", "m": "1", "tv": "2", "电视剧": "2", "剧集": "2", "2": "2", "zy": "3", "综艺": "3", "3": "3", "dm": "4", "动漫": "4", "4": "4", "qita": "24", "其他": "24", "24": "24" };
  if (map[low]) return map[low];
  for (var i = 0; i < SITE.types.length; i++) if (SITE.types[i].path.toLowerCase() === low) return SITE.types[i].id;
  if (/^\d+$/.test(s)) return s;
  return "1";
}
function pickSub(tid, extend) {
  if (!extend) return "";
  var obj = extend; if (typeof obj === "string") { try { obj = JSON.parse(obj); } catch (e) { obj = null; } }
  if (!obj || typeof obj !== "object") return "";
  var subs = SITE.subs[tid] || []; var vals = [];
  for (var k in obj) { if (!Object.prototype.hasOwnProperty.call(obj, k)) continue; var v = obj[k]; if (typeof v === "string" && v) vals.push(v); else if (v && typeof v === "object") { for (var k2 in v) if (typeof v[k2] === "string" && v[k2]) vals.push(v[k2]); } }
  for (var i = 0; i < subs.length; i++) for (var j = 0; j < vals.length; j++) if (vals[j] === subs[i][0] || vals[j] === subs[i][1]) return subs[i][0];
  return "";
}
function listUrl(tid, pg, sub) {
  var p = pageOf(pg);
  if (sub) { var tp = typePath(tid); return "/" + tp + "/" + sub + (p > 1 ? "/index" + p : "/index") + ".html"; }
  return "/list/?" + tid + (p > 1 ? "-" + p : "") + ".html";
}
function parsePageCount(html, fallback) {
  var m = html.match(/<ul class="pagination[^"]*">[\s\S]*?<\/ul>/i);
  var scope = m ? m[0] : "";
  var nums = scope.match(/index(\d+)\.html/gi); var max = 0;
  if (nums) for (var i = 0; i < nums.length; i++) { var n = parseInt(nums[i].replace(/\D/g, ""), 10); if (n > max) max = n; }
  if (max > 0) return max; return fallback || 999;
}
function metaContent(html, key) {
  var re = /<meta\b[^>]*>/gi, m;
  while ((m = re.exec(html)) !== null) {
    var tag = m[0]; var km = tag.match(/\b(?:property|name|itemprop)=["']?([^"'\s>]+)["']?/i);
    if (!km || km[1].toLowerCase() !== key.toLowerCase()) continue;
    var cm = tag.match(/\bcontent=["']([^"']*)["']/i); if (cm) return decodeEntities(cm[1]);
  } return "";
}
function parseList(html) {
  var out = []; var seen = {}; if (!html) return out;
  var scope = html; var s = html.indexOf('<ul class="threadlist"'); if (s >= 0) { var e = html.indexOf('</ul>', s); if (e > 0) scope = html.slice(s, e + 5); }
  var re = /<li\b[^>]*data-href="([^"]+)"[^>]*>/g; var m, starts = [];
  while ((m = re.exec(scope)) !== null) starts.push({ href: m[1], at: m.index, end: re.lastIndex });
  for (var i = 0; i < starts.length; i++) {
    var beg = starts[i].at; var fin = (i + 1 < starts.length) ? starts[i + 1].at : scope.length;
    var chunk = scope.slice(beg, fin);
    var id = starts[i].href; if (!id || seen[id]) continue;
    var name = ""; var nm = chunk.match(/<h2>\s*<a[^>]*title="([^"]+)"/); if (nm) name = cleanTitle(nm[1]);
    if (!name) { var am = chunk.match(/<img[^>]*alt="([^"]+)"/); if (am) name = cleanTitle(am[1]); }
    if (!name) { var hm = chunk.match(/<h2>[^<]*<a[^>]*>([^<]{1,60})<\/a>/); if (hm) name = cleanTitle(hm[1]); }
    if (!name) continue;
    var pic = "";
    // 列表页真实图片在 src 属性（data-original 不存在），优先取 src
    // 用非贪婪 [^>]*? 避免匹配到 onerror 里的 this.src=
    var pm = chunk.match(/<img[^>]*?src=["']([^"']+)["']/i) ||
             chunk.match(/<img[^>]*?data-original=["']([^"']+)["']/i) ||
             chunk.match(/<img[^>]*?data-src=["']([^"']+)["']/i) ||
             chunk.match(/<img[^>]*?data-background=["']([^"']+)["']/i);
    if (pm && usableUrl(pm[1])) pic = resolveUrl(activeHost + "/", pm[1]);
    var remark = ""; var rm = chunk.match(/<span class="hdtag"[^>]*>([^<]{1,30})<\/span>/);
    if (rm) remark = stripTags(rm[1]).trim();
    if (!remark) { var rt = chunk.match(/<span class="rating"[^>]*>[\s\S]*?([\d.]+)分/); if (rt) remark = rt[1] + "分"; }
    if (!remark) { var dt = chunk.match(/class="update-time"[^>]*>([^<]{1,30})<\/span>/); if (dt) remark = stripTags(dt[1]).trim(); }
    seen[id] = true; out.push({ vod_id: id, vod_name: name, vod_pic: pic, vod_remarks: remark });
  }
  return out;
}
function parseDetail(html) {
  var vod = { vod_id: "", vod_name: "", vod_pic: "", vod_remarks: "", vod_content: "", vod_year: "", vod_area: "", vod_actor: "", vod_director: "" };
  var title = metaContent(html, "og:title"); if (title) vod.vod_name = cleanTitle(title);
  if (!vod.vod_name) { var h1 = html.match(/<h1[^>]*>([\s\S]{1,80}?)<\/h1>/); if (h1) vod.vod_name = cleanTitle(h1[1]); }
  var pic = metaContent(html, "og:image"); if (pic) vod.vod_pic = resolveUrl(activeHost + "/", pic);
  var desc = metaContent(html, "og:description"); if (desc) vod.vod_content = stripTags(desc).slice(0, 500);
  vod.vod_year = metaContent(html, "og:video:update_date"); if (vod.vod_year) vod.vod_year = vod.vod_year.replace(/^(\d{4}).*$/, "$1");
  vod.vod_area = metaContent(html, "og:video:area");
  vod.vod_actor = metaContent(html, "og:video:actor");
  vod.vod_director = metaContent(html, "og:video:director");
  return vod;
}
function parseLines(html) {
  var froms = []; var urls = []; var seenHref = {};
  var chunks = html.split('id="player_list"'); for (var ci = 1; ci < chunks.length; ci++) {
    var chunk = chunks[ci]; var lineName = ""; var bn = chunk.match(/<b>([^<]*)<\/b>/); if (bn) lineName = stripTags(bn[1]).trim();
    if (lineName) { var idx = lineName.indexOf("』"); if (idx >= 0) lineName = lineName.slice(idx + 1); }
    if (!lineName) lineName = "线路" + froms.length + 1;
    var eps = []; var re = /<li[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([^<]*)<\/a>/g; var m; var isFakeLine = false;
    while ((m = re.exec(chunk)) !== null) {
      var href = m[1]; var ename = stripTags(m[2]).trim(); if (!ename) { var tnm = m[0].match(/title="([^"]+)"/); if (tnm) ename = stripTags(tnm[1]).trim(); }
      if (!ename) { var num = eps.length + 1; ename = "第" + num + "集"; }
      // 识别假线路：play-1-N.html (云播I线) 返回假 m3u8（图片流）
      if (/\/play-1-\d+\.html$/i.test(href)) isFakeLine = true;
      if (seenHref[href]) continue; seenHref[href] = true;
      eps.push(ename + "$" + href);
    }
    if (eps.length && !isFakeLine) { froms.push(lineName); urls.push(eps.join("#")); }
  }
  if (!froms.length) { var ov = metaContent(html, "og:video"); if (ov) { froms.push("默认"); urls.push("第1集$" + ov); } }
  return { from: froms.join("$$$"), url: urls.join("$$$") };
}
function b64Decode(text) {
  var s = String(text == null ? "" : text).replace(/[^A-Za-z0-9+/=]/g, ""); var out = ""; var buf = 0; var bits = 0;
  for (var i = 0; i < s.length; i++) { var c = s.charAt(i); if (c === "=") break; var v = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".indexOf(c); if (v < 0) continue; buf = (buf << 6) | v; bits += 6; if (bits >= 8) { bits -= 8; out += String.fromCharCode((buf >> bits) & 0xff); } }
  return out;
}
function parsePlayUrl(html) {
  var m = html.match(/var\s+now\s*=\s*base64decode\(\s*["']([^"']+)["']\s*\)/i);
  if (m) { var d = b64Decode(m[1]); if (/^https?:\/\//i.test(d)) return d; }
  var m2 = html.match(/https?:\/\/[^\s"'<>]+\.m3u8[^\s"'<>]*/i); if (m2) return m2[0];
  var m3 = html.match(/<iframe[^>]+src=["']([^"']+)["']/i); if (m3) return { iframe: m3[1] };
  return "";
}

/* ============================ 搜索索引 ============================ */
function parseRss(xml) {
  var out = []; var re = /<item>([\s\S]*?)<\/item>/g; var m;
  function cdata(block, tag) { var r = new RegExp("<" + tag + "[^>]*>([\\s\\S]*?)</" + tag + ">", "i"); var mm = block.match(r); if (!mm) return ""; return decodeEntities(mm[1].replace(/<!\[CDATA\[/, "").replace(/\]\]>/, "").trim()); }
  while ((m = re.exec(xml)) !== null) {
    var t = cdata(m[1], "title"); var l = cdata(m[1], "link"); if (!t || !l) continue;
    var p = l.replace(/^https?:\/\/[^/]+/i, ""); out.push({ vod_id: p, vod_name: t, vod_pic: "", vod_remarks: "" });
  } return out;
}
async function ensureIndex() {
  if (indexBusy) return; if (indexAt && Date.now() - indexAt < INDEX_TTL && Object.keys(searchIndex).length > 50) return;
  indexBusy = true;
  try {
    var urls = ["/xml/rss.xml"]; for (var i = 0; i < SITE.types.length; i++) urls.push(listUrl(SITE.types[i].id, 1, ""));
    var pages = await Promise.all(urls.map(function (u) { return httpGet(u, { cache: true }); }));
    for (var i = 0; i < pages.length; i++) {
      var items = (i === 0) ? parseRss(pages[i]) : parseList(pages[i]);
      for (var j = 0; j < items.length; j++) if (!searchIndex[items[j].vod_id]) searchIndex[items[j].vod_id] = items[j];
    }
    indexAt = Date.now();
  } finally { indexBusy = false; }
}
async function deepScan() {
  try {
    var tasks = []; for (var i = 0; i < SITE.types.length; i++) for (var pg = 2; pg <= 4; pg++) tasks.push(listUrl(SITE.types[i].id, pg, ""));
    var pages = await Promise.all(tasks.map(function (u) { return httpGet(u, { cache: true }); }));
    for (var i = 0; i < pages.length; i++) {
      var items = parseList(pages[i]); for (var j = 0; j < items.length; j++) if (!searchIndex[items[j].vod_id]) searchIndex[items[j].vod_id] = items[j];
    }
  } catch (e) {}
}
function matchIndex(kw) {
  var needle = String(kw || "").replace(/\s+/g, "").toLowerCase(); var out = [];
  if (!needle) return out;
  for (var id in searchIndex) { var v = searchIndex[id]; var name = String(v.vod_name || "").replace(/\s+/g, "").toLowerCase(); var slug = String(v.vod_id || "").toLowerCase(); if (name.indexOf(needle) >= 0 || slug.indexOf(needle) >= 0) out.push(v); }
  return out;
}
async function enrich(items) {
  var need = []; for (var i = 0; i < items.length && need.length < 8; i++) if (!items[i].vod_pic) need.push(items[i]);
  if (!need.length) return;
  var pages = await Promise.all(need.map(function (v) { return httpGet(v.vod_id, { cache: true }); }));
  for (var i = 0; i < need.length; i++) { var html = pages[i]; if (!html) continue; var name = metaContent(html, "og:title"); var pic = metaContent(html, "og:image"); if (name) need[i].vod_name = name; if (pic) need[i].vod_pic = resolveUrl(activeHost + "/", pic); }
}

/* ============================ 六个路由 ============================ */
function init(cfg) {
  pageCache = {}; playCache = {}; searchIndex = {}; indexAt = 0; indexBusy = false; activeHost = SITE.hosts[0];
  console.log("[" + SITE.name + "] " + VERSION + " init");
  return true;
}
async function home(filter) {
  try {
    var classes = []; for (var i = 0; i < SITE.types.length; i++) classes.push({ type_id: SITE.types[i].id, type_name: SITE.types[i].name });
    var filters = {}; for (var i = 0; i < SITE.types.length; i++) {
      var subs = SITE.subs[SITE.types[i].id] || []; var vals = [{ name: "全部", value: "" }];
      for (var j = 0; j < subs.length; j++) vals.push({ name: subs[j][1], value: subs[j][0] });
      filters[SITE.types[i].id] = [{ name: "类型", values: vals }];
    }
    return JSON.stringify({ class: classes, filters: filters });
  } catch (e) { return JSON.stringify({ class: [], filters: {} }); }
}
async function homeVod() { return JSON.stringify({ list: [] }); }
async function category(tid, pg, filter, extend) {
  var page = pageOf(pg); tid = normTid(tid); var sub = pickSub(tid, extend);
  try {
    var html = await httpGet(listUrl(tid, page, sub));
    var items = parseList(html);
    var pgCount = parsePageCount(html, 999);
    // 版本自证：首条角标
    if (items.length > 0) items[0].vod_remarks = (items[0].vod_remarks ? items[0].vod_remarks + " · " : "") + VERSION;
    return JSON.stringify({ page: page, pagecount: pgCount, limit: PAGE_SIZE, total: pgCount * PAGE_SIZE, list: items });
  } catch (e) { return JSON.stringify({ page: page, pagecount: 1, limit: PAGE_SIZE, total: 0, list: [] }); }
}
async function detail(id) {
  try {
    var raw = Array.isArray(id) ? (id.length ? id[0] : "") : String(id == null ? "" : id);
    if (!raw) return JSON.stringify({ list: [] });
    var path = /^https?:\/\//i.test(raw) ? pathWithQuery(raw.split("#")[0]) : (raw.charAt(0) === "/" ? raw : "/" + raw);
    var html = await httpGet(path);
    if (!html || html.length < 200) return JSON.stringify({ list: [] });
    var vod = parseDetail(html); var lines = parseLines(html);
    vod.vod_id = path; if (!vod.vod_name) vod.vod_name = "未知影片";
    vod.vod_play_from = lines.from; vod.vod_play_url = lines.url;
    return JSON.stringify({ list: [vod] });
  } catch (e) { return JSON.stringify({ list: [] }); }
}
function playResult(url, extra) {
  if (!url) return JSON.stringify({ parse: 0, url: "", msg: (extra && extra.msg) || "解析失败，请换线路" });
  var out = { parse: 0, url: url, header: { "User-Agent": UA }, Header: { "User-Agent": UA } };
  var low = String(url).toLowerCase().split("?")[0];
  if (low.indexOf(".m3u8") >= 0 || low.indexOf("/m3u8") >= 0) out.format = "application/vnd.apple.mpegurl";
  else if (low.indexOf(".mpd") >= 0) out.format = "application/dash+xml";
  else if (low.indexOf(".mp4") >= 0 || low.indexOf("/mp4") >= 0) out.format = "video/mp4";
  if (extra && extra.iframe) out.parse = 1;
  return JSON.stringify(out);
}
async function play(flag, id) {
  try {
    var raw = Array.isArray(id) ? (id.length ? id[0] : "") : String(id == null ? "" : id); if (!raw) return playResult("", { msg: "缺少播放地址" });
    var path = /^https?:\/\//i.test(raw) ? pathWithQuery(raw.split("#")[0]) : (raw.charAt(0) === "/" ? raw : "/" + raw);
    var html = await httpGet(path, { play: true }); if (!html) return playResult("", { msg: "播放页获取失败" });
    var pu = parsePlayUrl(html);
    if (typeof pu === "string" && pu) return playResult(pu);
    if (pu && pu.iframe) return playResult(pu.iframe, { iframe: true });
    return playResult(activeHost + path, { sniff: true });
  } catch (e) { return playResult("", { msg: "播放解析异常" }); }
}
async function search(wd, quick, pg) {
  var page = pageOf(pg); var kw = String(wd == null ? "" : wd).trim();
  if (!kw) return JSON.stringify({ page: page, pagecount: 1, limit: PAGE_SIZE, total: 0, list: [] });
  var items = []; var ok = false;
  // 1) 站点真搜索（若某天关闭验证码就能用）
  try { var html = await httpGet("/search.php?searchword=" + enc(kw), { cache: false });
    if (html && html.indexOf("系统安全验证") < 0 && html.indexOf("vdimgck") < 0) { items = parseList(html); ok = true; } } catch (e) {}
  // 2) 本地索引
  if (!ok || !items.length) { await ensureIndex(); items = matchIndex(kw); if (!items.length) { await deepScan(); items = matchIndex(kw); } }
  if (items.length) await enrich(items);
  if (items.length > 0) items[0].vod_remarks = (items[0].vod_remarks ? items[0].vod_remarks + " · " : "") + VERSION;
  var pageCount = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  var list = page <= pageCount ? items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE) : [];
  return JSON.stringify({ page: page, pagecount: Math.max(pageCount, page), limit: PAGE_SIZE, total: items.length, list: list });
}

/* --------------------------------- 导出 --------------------------------- */
export function __jsEvalReturn() { return { init, home, homeVod, category, detail, play, search }; }