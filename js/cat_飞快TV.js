/*
 * App 端 cat 源（QuickJS 契约）——飞快TV
 * 站点：https://feikuai.in / https://feikuai.cc
 * 版本：v1.2  2026-12-06（修真机中文乱码：不再对已解码 Unicode 串二次转码）
 * 关键点：
 *   - 分类走 /vodshow/{tid}--------{pg}---.html，每页 40 条
 *   - 搜索走 /vodsearch/{kw}----------{pg}---.html（module-card-item 结构）
 *   - 详情页嵌入 <script id="fk-online-download-data"> JSON，直接拿线路名、集名与 sid/nid
 *   - 播放页 player_aaaa (encrypt=2) 解 base64 再 url 解码得直链 m3u8
 *   - 契约：六路由均返回 JSON 字符串，无 Web API，播放头只给 UA，带 format
 */

const SITE = {
  name: "飞快TV",
  hosts: [
    "https://feikuai.in",
    "https://feikuai.cc"
  ],
  // 供首页 class、筛选与 tid 兼容
  classes: [
    { type_id: "1", type_name: "电影" },
    { type_id: "2", type_name: "剧集" },
    { type_id: "3", type_name: "综艺" },
    { type_id: "4", type_name: "动漫" }
  ],
  // 年份/地区筛选值（年份倒序、地区常用）
  filterYears: (function () {
    var arr = [];
    for (var y = 2026; y >= 2010; y--) arr.push(String(y));
    arr.unshift(""); // 全部
    return arr;
  })(),
  filterAreas: ["", "大陆", "香港", "台湾", "日本", "韩国", "泰国", "美国", "英国", "法国", "德国", "其他"]
};

const UA = "Mozilla/5.0 (Linux; Android 13; SM-S9080) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";
const VERSION = "v1.2";
const TIMEOUT = 18000;            // 单次请求超时
const PAGE_SIZE = 40;             // 分类/搜索每页条数
const CACHE_TTL = 5 * 60 * 1000;  // 列表/详情缓存 5 分钟
const PLAY_CACHE_TTL = 60 * 1000; // 播放页 1 分钟（避免 m3u8 过期）

var activeHost = SITE.hosts[0];
var pageCache = {};
var playCache = {};

/* ============================ 二进制串 → UTF-8（harness 兼容） ============================ */
function bytesToUtf8(str) {
  var bytes = [];
  for (var i = 0; i < str.length; i++) bytes.push(str.charCodeAt(i) & 0xff);
  var out = '';
  for (var i = 0; i < bytes.length;) {
    var b = bytes[i++];
    if (b < 0x80) { out += String.fromCharCode(b); continue; }
    var n = (b >> 5) === 0x6 ? 2 : (b >> 4) === 0xE ? 3 : (b >> 3) === 0x1E ? 4 : 0;
    if (n === 0 || i + n - 1 > bytes.length) { out += String.fromCharCode(0xFFFD); continue; }
    var code = b & ((1 << (8 - n)) - 1);
    var ok = true;
    for (var j = 1; j < n; j++) {
      var cont = bytes[i++];
      if ((cont >> 6) !== 2) { ok = false; break; }
      code = (code << 6) | (cont & 0x3F);
    }
    if (!ok) { out += String.fromCharCode(0xFFFD); continue; }
    if (code > 0xFFFF) {
      code -= 0x10000;
      out += String.fromCharCode(0xD800 | (code >> 10), 0xDC00 | (code & 0x3FF));
    } else {
      out += String.fromCharCode(code);
    }
  }
  return out;
}
function maybeDecodeUtf8(html) {
  if (!html) return html;
  // App 真机：Connect.java 用 new String(bytes, "UTF-8") 解码，返回的是正常 Unicode 串（中文码位 >255），
  // 这种绝对不能再转一次码；只有整串码位都 ≤255 时才是 latin1 字节串（测试台 req 用 toString('binary')）。
  // 因此这里必须扫全串，不能只看开头（开头 2000 字符全是 ASCII，会误判）。
  for (var i = 0; i < html.length; i++) {
    if (html.charCodeAt(i) > 255) return html;
  }
  return bytesToUtf8(html);
}

/* ============================ 纯 JS URL 工具 ============================ */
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
  var p = String(path || "");
  var absolute = p.charAt(0) === "/";
  var trailing = p.length > 1 && p.charAt(p.length - 1) === "/";
  var parts = p.split("/");
  var out = [];
  for (var i = 0; i < parts.length; i++) {
    var seg = parts[i];
    if (seg === "" || seg === ".") continue;
    if (seg === "..") { if (out.length) out.pop(); continue; }
    out.push(seg);
  }
  var res = out.join("/");
  if (absolute) res = "/" + res;
  if (trailing && res.charAt(res.length - 1) !== "/") res += "/";
  return res || (absolute ? "/" : "");
}
function resolveUrl(base, rel) {
  var s = String(rel == null ? "" : rel).trim();
  if (!s) return String(base || "");
  if (/^data:/i.test(s)) return "";
  var r = splitUrl(s);
  if (r.scheme) return decodeEntities(s);
  var b = splitUrl(base);
  var scheme = b.scheme || "https";
  var host = r.host || b.host;
  if (!host) return s;
  var path = r.path || "";
  if (!r.host) {
    if (path === "" && (r.query || r.hash)) path = b.path || "/";
    else {
      if (path.charAt(0) !== "/") {
        var bp = b.path || "/";
        var cut = bp.lastIndexOf("/");
        path = (cut >= 0 ? bp.slice(0, cut + 1) : "/") + path;
      }
      path = normalizePath(path);
    }
  }
  return decodeEntities(scheme + "://" + host + path + (r.query || "") + (r.hash || ""));
}
function originOf(url) {
  var u = splitUrl(url);
  return u.host ? (u.scheme || "https") + "://" + u.host + "/" : "";
}
function pathWithQuery(url) {
  var u = splitUrl(url);
  if (!u.host) return String(url || "");
  return u.path + (u.query || "");
}
function decodeEntities(s) {
  var t = String(s == null ? "" : s);
  t = t.replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"').replace(/&#0?39;/g, "'").replace(/&apos;/gi, "'").replace(/&nbsp;/gi, " ");
  return t;
}
function stripTags(html) {
  var t = String(html == null ? "" : html)
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/[\t\r\n]+/g, " ");
  for (var i = 0; i < 3; i++) {
    var d = decodeEntities(t);
    if (d === t) break;
    t = d;
  }
  return t.replace(/\s{2,}/g, " ").trim();
}
function usableUrl(v) {
  var s = String(v == null ? "" : v).trim();
  if (!s) return false;
  if (/^data:/i.test(s)) return false;
  return /^https?:\/\//i.test(s) || /^\/\//.test(s) || (s.charAt(0) === "/" && s.charAt(1) !== "/");
}

/* ============================ 请求层 ============================ */
function reqHeaders(url) {
  return {
    "User-Agent": UA,
    Referer: originOf(url),
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9"
  };
}
function httpGet(url, options) {
  // options: { cache: true|false, timeout: ms }
  var useCache = options && options.cache !== false;
  var ttl = options && options.play ? PLAY_CACHE_TTL : CACHE_TTL;
  var cache = options && options.play ? playCache : pageCache;

  if (useCache) {
    var hit = cache[url];
    if (hit && Date.now() - hit.t < ttl) return Promise.resolve(hit.html);
  }

  // 多域名并发：activeHost 先，其余跟上
  var hosts = [activeHost];
  for (var i = 0; i < SITE.hosts.length; i++) if (SITE.hosts[i] !== activeHost) hosts.push(SITE.hosts[i]);

  return new Promise(function (resolve) {
    var done = false;
    var remaining = hosts.length;
    function finish(html, host) {
      if (done) return;
      done = true;
      if (html) activeHost = host;
      if (html && useCache) cache[url] = { t: Date.now(), html: html };
      resolve(html || "");
    }

    hosts.forEach(function (h) {
      var full = /^https?:\/\//i.test(url) ? url : h + url;
      try {
        var prom;
        if (typeof _http === "function") {
          // 真并发 _http
          prom = new Promise(function (r) {
            var timer = setTimeout(function () { r({ code: "", content: "", headers: {} }); }, TIMEOUT + 500);
            _http(full, {
              method: "GET",
              headers: reqHeaders(full),
              timeout: TIMEOUT,
              complete: function (res) {
                clearTimeout(timer);
                r(res);
              }
            });
          });
        } else {
          // 退回同步 req（App 里 req 返回对象，Promise 包一下）
          prom = Promise.resolve(req(full, { method: "GET", headers: reqHeaders(full), timeout: TIMEOUT }));
        }
        prom.then(function (resp) {
          var content = resp && resp.content ? resp.content : "";
          content = maybeDecodeUtf8(content);
          if (content && content.length > 500) finish(content, h);
          else { remaining--; if (remaining === 0) finish("", ""); }
        })["catch"](function () {
          remaining--;
          if (remaining === 0) finish("", "");
        });
      } catch (e) {
        remaining--;
        if (remaining === 0) finish("", "");
      }
    });
  });
}

/* ============================ 解析层 ============================ */
// 解析海报卡片（分类/首页推荐/今日更新等）
function parsePosterList(html, opts) {
  opts = opts || {};
  var out = [];
  var seen = {};
  if (!html) return out;

  // 截取真正的列表容器：<div class="module-main module-page "> 到下一个 <div class="module-main" 或 <div id="page"
  var start = html.indexOf('class="module-main module-page"');
  if (start < 0) start = html.indexOf('class="module-main module-page ');
  if (start < 0) start = 0;
  var scope = html.slice(start);
  // 只取第一个 module-items.block
  var blockEnd = scope.indexOf('<div class="module-main');
  if (blockEnd < 0) blockEnd = scope.indexOf('<div id="page"');
  if (blockEnd > 0) scope = scope.slice(0, blockEnd);

  // <a href="/voddetail/123.html" title="名字" ...> ... </a>
  var re = /<a\b([^>]*href="[^"]*\/voddetail\/(\d+)\.html"[^>]*)>([\s\S]*?)<\/a>/g;
  var m;
  while ((m = re.exec(scope)) !== null) {
    var tag = m[1];
    var id = m[2];
    var inner = m[3];
    if (!id || seen[id]) continue;

    // 名称：title 属性优先
    var name = "";
    var tm = tag.match(/title=["']([^"']+)["']/);
    if (tm) name = cleanTitle(tm[1]);
    // 兜底：module-poster-item-title
    if (!name) {
      var im = inner.match(/class="module-poster-item-title"[^>]*>([^<]{1,60})/);
      if (im) name = cleanTitle(im[1]);
    }
    // 兜底：img alt
    if (!name) {
      var am = inner.match(/alt=["']([^"']{1,60})["']/);
      if (am) name = cleanTitle(am[1]);
    }
    if (!name) continue;

    // 封面：data-original / data-src / data-remote / data-local（任一非空）
    var pic = "";
    var pm = inner.match(/data-original=["']([^"']+)["']/) ||
             inner.match(/data-src=["']([^"']+)["']/) ||
             inner.match(/data-remote=["']([^"']+)["']/) ||
             inner.match(/data-local=["']([^"']+)["']/);
    if (pm && usableUrl(pm[1])) pic = resolveUrl(activeHost + "/", pm[1]);

    // 备注：module-item-note
    var remark = "";
    var rm = inner.match(/class="module-item-note"[^>]*>([^<]{1,30})/);
    if (rm) remark = stripTags(rm[1]).trim();

    seen[id] = true;
    out.push({
      vod_id: id,
      vod_name: name,
      vod_pic: pic,
      vod_remarks: remark
    });
  }
  return out;
}

// 解析搜索结果卡片（module-card-item）
function parseSearchList(html) {
  var out = [];
  var seen = {};
  if (!html) return out;

  // 定位到 resultList 容器
  var start = html.indexOf('id="resultList"');
  var scope = start >= 0 ? html.slice(start) : html;
  var end = scope.indexOf('id="page"');
  if (end > 0) scope = scope.slice(0, end);

  // 每个卡片以 <div class="module-card-item module-item"> 开始
  var cardStarts = [];
  var reCard = /<div class="module-card-item module-item">/g;
  var mc;
  while ((mc = reCard.exec(scope)) !== null) cardStarts.push(mc.index);
  for (var i = 0; i < cardStarts.length; i++) {
    var block = scope.slice(cardStarts[i], cardStarts[i + 1] || scope.length);
    // 详情链接
    var hm = block.match(/href="(\/voddetail\/(\d+)\.html)"/);
    if (!hm) continue;
    var href = hm[1];
    var id = hm[2];
    if (seen[id]) continue;

    // 标题
    var name = "";
    var tm = block.match(/class="module-card-item-title"[^>]*>\s*<strong>([^<]+)<\/strong>/);
    if (tm) name = cleanTitle(tm[1]);
    else {
      var am = block.match(/alt=["']([^"']{1,60})["']/);
      if (am) name = cleanTitle(am[1]);
    }
    if (!name) continue;

    // 备注
    var remark = "";
    var rm = block.match(/class="module-item-note"[^>]*>([^<]{1,30})/);
    if (rm) remark = stripTags(rm[1]).trim();

    // 封面
    var pic = "";
    var pm = block.match(/data-original=["']([^"']+)["']/) ||
             block.match(/data-src=["']([^"']+)["']/) ||
             block.match(/data-remote=["']([^"']+)["']/) ||
             block.match(/data-local=["']([^"']+)["']/);
    if (pm && usableUrl(pm[1])) pic = resolveUrl(activeHost + "/", pm[1]);

    seen[id] = true;
    out.push({ vod_id: id, vod_name: name, vod_pic: pic, vod_remarks: remark });
  }
  return out;
}

function cleanTitle(s) {
  var t = stripTags(s);
  t = t.replace(/[\s\u3000|｜\-—_、,，]+$/g, "");
  t = t.replace(/(免费在线观看全集|在线免费观看|免费观看全集|完整版免费在线观看|完整版在线观看|高清在线观看|免费观看|在线观看|高清在线|免费看高清|免费看|完整版)$/g, "");
  t = t.replace(/[\s\u3000|｜\-—_、,，]+$/g, "");
  return t;
}

// 解析分页：尝试拿“尾页”链接里的页码
function parsePageCount(html, type) {
  // type: "category" / "search"
  // tail link pattern: /vodshow/1--------1940---.html  或 /vodsearch/关键词----------1940---.html
  var tailRe = type === "search"
    ? /<a[^>]+href="[^"]*----------(\d+)---.html"[^>]*>\s*尾页\s*<\/a>/
    : /<a[^>]+href="[^"]*--------(\d+)---.html"[^>]*>\s*尾页\s*<\/a>/;
  var m = html.match(tailRe);
  if (m) return parseInt(m[1], 10);
  // 兜底：取所有分页数字最大
  var numRe = type === "search"
    ? /<a[^>]+href="[^"]*----------(\d+)---.html"/g
    : /<a[^>]+href="[^"]*--------(\d+)---.html"/g;
  var max = 1, nm;
  while ((nm = numRe.exec(html)) !== null) {
    var n = parseInt(nm[1], 10);
    if (n > max) max = n;
  }
  return max;
}

// 从详情页抽取 <script id="fk-online-download-data"> JSON
function parseDetailSources(html, videoId) {
  var m = html.match(/<script[^>]*id="fk-online-download-data"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return null;
  var raw = m[1].replace(/\\\//g, "/");
  var data;
  try { data = JSON.parse(raw); } catch (e) { return null; }
  if (!data || !data.sources || !data.sources.length) return null;

  // 按 sid 保证顺序，且线路名用 show
  var linesFrom = [];
  var linesUrl = [];
  var sourceMap = {};
  data.sources.forEach(function (src) {
    if (!src.episodes || !src.episodes.length) return;
    var sid = String(src.sid);
    var show = src.show || ("线路" + sid);
    var eps = src.episodes.slice().sort(function (a, b) { return (a.nid || 0) - (b.nid || 0); });
    var urlArr = eps.map(function (e) {
      var nid = e.nid || 1;
      var name = e.name || ("第" + nid + "集");
      // play 路由
      return name + "$" + "/vodplay/" + videoId + "-" + sid + "-" + nid + ".html";
    });
    sourceMap[sid] = { from: show, urls: urlArr };
  });
  // 按 sid 递增拼装
  var sids = Object.keys(sourceMap).sort(function (a, b) { return parseInt(a,10) - parseInt(b,10); });
  sids.forEach(function (sid) {
    linesFrom.push(sourceMap[sid].from);
    linesUrl.push(sourceMap[sid].urls.join("#"));
  });
  return { from: linesFrom.join("$$$"), url: linesUrl.join("$$$") };
}

// 兜底：解析详情页老式 /vodplay/ID-sid-nid.html
function parseDetailLinesOld(html) {
  var re = /href="(\/vodplay\/\d+-(\d+)-\d+\.html)"[^>]*>\s*(?:<[^>]+>\s*)*([^<\s][^<]{0,15})/g;
  var groups = {};
  var m;
  while ((m = re.exec(html)) !== null) {
    var sid = m[2];
    var label = stripTags(m[3]).trim();
    var full = resolveUrl(activeHost + "/", m[1]);
    if (!label || /^(立即播放|播放)$/.test(label)) label = "第" + (groups[sid] ? groups[sid].length + 1 : 1) + "集";
    if (!groups[sid]) groups[sid] = [];
    groups[sid].push(label + "$" + full);
  }
  var sids = Object.keys(groups).sort(function (a, b) { return parseInt(a,10) - parseInt(b,10); });
  if (!sids.length) return { from: "默认", url: "" };
  var from = [], url = [];
  sids.forEach(function (sid, i) {
    from.push("线路" + sid);
    url.push(groups[sid].join("#"));
  });
  return { from: from.join("$$$"), url: url.join("$$$") };
}

// 详情字段解析
function parseDetailFields(html, videoId) {
  var vod = { vod_id: videoId, vod_name: "", vod_pic: "", vod_year: "", vod_remarks: "", vod_content: "", vod_actor: "", vod_director: "" };

  // 片名 h1
  var m = html.match(/<h1[^>]*>([^<]{1,60})/);
  if (m) vod.vod_name = cleanTitle(m[1]);

  // 年份：从 module-info-tag 里的四位数
  var ym = html.match(/(?:class="module-info-tag-link"[^>]*>)((?:19|20)\d{2})/);
  if (!ym) ym = html.match(/[（(]\s*((?:19|20)\d{2})\s*[）)]/);
  if (ym) vod.vod_year = ym[1];

  // 封面：优先 mac_history_set data-pic
  var pic = "";
  var pm = html.match(/mac_history_set[^>]+data-pic="([^"]+)"/);
  if (pm && usableUrl(pm[1])) pic = pm[1];
  // 备选：JSON-LD thumbnailUrl 数组
  if (!pic) {
    var ld = html.match(/"thumbnailUrl"\s*:\s*\[([^\]]+)\]/);
    if (ld) {
      var urls = ld[1].match(/"([^"]+)"/g);
      if (urls) {
        for (var i = 0; i < urls.length; i++) {
          var u = urls[i].slice(1, -1);
          if (u.indexOf("speed.bookmarks.best") >= 0) { pic = u; break; }
        }
        if (!pic && urls[0]) pic = urls[0].slice(1, -1);
      }
    }
  }
  if (!pic) {
    var og = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i);
    if (og && usableUrl(og[1])) pic = og[1];
  }
  if (pic) vod.vod_pic = resolveUrl(activeHost + "/", pic);

  // 备注/状态：状态：
  var rm = html.match(/<span class="module-info-item-title">状态：<\/span>\s*<div class="module-info-item-content">\s*([^<]+)/);
  if (rm) vod.vod_remarks = stripTags(rm[1]).trim();

  // 简介
  var dm = html.match(/id="fkVodIntroContent"[^>]*>([\s\S]*?)<\/div>/);
  if (dm) vod.vod_content = stripTags(dm[1]).slice(0, 500);

  // 导演
  var dm2 = html.match(/<span class="module-info-item-title">导演：<\/span>\s*<div class="module-info-item-content">\s*([^<]+)/);
  if (dm2) vod.vod_director = stripTags(dm2[1]).trim();

  // 主演
  var am2 = html.match(/<span class="module-info-item-title">主演：<\/span>\s*<div class="module-info-item-content">\s*([^<]+)/);
  if (am2) vod.vod_actor = stripTags(am2[1]).trim();

  return vod;
}

/* ============================ URL 构造 ============================ */
function buildCategoryPath(tid, pg, extend) {
  var page = parseInt(pg, 10) || 1;
  var area = (extend && extend.area) ? String(extend.area) : "";
  var year = (extend && extend.year) ? String(extend.year) : "";
  var encArea = encodeURIComponent(area);
  var encYear = encodeURIComponent(year);

  // /vodshow/{tid}--------{pg}---.html
  // 筛选规则：area 和 year 组合在 tid 后面
  // 例：/vodshow/1-大陆--------2026.html  /vodshow/1-大陆-------2---2026.html
  if (page <= 1) {
    if (area && year) return "/vodshow/" + tid + "-" + encArea + "----------" + encYear + ".html";
    if (area) return "/vodshow/" + tid + "-" + encArea + "----------.html";
    if (year) return "/vodshow/" + tid + "-----------" + encYear + ".html";
    return "/vodshow/" + tid + "-----------.html";
  }
  // page > 1
  if (area && year) return "/vodshow/" + tid + "-" + encArea + "-------" + page + "---" + encYear + ".html";
  if (area) return "/vodshow/" + tid + "-" + encArea + "-------" + page + "---.html";
  if (year) return "/vodshow/" + tid + "--------" + page + "---" + encYear + ".html";
  return "/vodshow/" + tid + "--------" + page + "---.html";
}
function buildSearchPath(kw, pg) {
  var page = parseInt(pg, 10) || 1;
  var encKw = encodeURIComponent(kw);
  return "/vodsearch/" + encKw + "----------" + page + "---.html";
}
function buildDetailPath(id) {
  var raw = Array.isArray(id) ? (id[0] || "") : (id || "");
  raw = String(raw).trim();
  if (/^https?:\/\//i.test(raw)) return pathWithQuery(raw.split("#")[0]);
  if (raw.charAt(0) === "/") return raw;
  var m = raw.match(/(\d+)/);
  return m ? "/voddetail/" + m[1] + ".html" : "";
}

/* ============================ 播放解析 ============================ */
// 解析 player_aaaa
function parsePlayerAaaa(html) {
  var at = html.indexOf("var player_aaaa");
  if (at < 0) at = html.indexOf("player_aaaa");
  if (at < 0) return null;
  var start = html.indexOf("{", at);
  if (start < 0) return null;
  var depth = 0, inStr = false, ch = "", esc = false;
  for (var i = start; i < html.length; i++) {
    var c = html.charAt(i);
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === ch) inStr = false;
      continue;
    }
    if (c === '"' || c === "'") { inStr = true; ch = c; }
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) {
        var raw = html.slice(start, i + 1).replace(/\\\//g, "/");
        try { return JSON.parse(raw); } catch (e) {}
        return null;
      }
    }
  }
  return null;
}

// base64 解码（纯 JS）
function b64Decode(str) {
  var s = String(str).replace(/[^A-Za-z0-9+/=]/g, "");
  var out = "", buf = 0, bits = 0;
  var b64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (var i = 0; i < s.length; i++) {
    var c = s.charAt(i);
    if (c === "=") break;
    var v = b64.indexOf(c);
    if (v < 0) continue;
    buf = (buf << 6) | v;
    bits += 6;
    if (bits >= 8) { bits -= 8; out += String.fromCharCode((buf >> bits) & 0xff); }
  }
  return out;
}
// percent decode
function percentDecode(s) {
  var t = String(s).replace(/\+/g, " ");
  try { return decodeURIComponent(t); } catch (e) {}
  return t.replace(/%([0-9a-fA-F]{2})/g, function (_, h) { return String.fromCharCode(parseInt(h, 16)); });
}

// 解密 url：encrypt 1=urlencode, 2=base64+urlencode
function decodePlayUrl(encUrl, encrypt) {
  var u = String(encUrl || "").replace(/\\\//g, "/");
  var mode = parseInt(encrypt, 10) || 0;
  if (mode === 1) {
    var once = percentDecode(u);
    if (/%[0-9a-fA-F]{2}/.test(once)) once = percentDecode(once);
    return once;
  }
  if (mode === 2) {
    var raw = b64Decode(u);
    if (/%[0-9a-fA-F]{2}/.test(raw)) return percentDecode(raw);
    return raw;
  }
  return u;
}

function playResult(url, extra) {
  if (!url) return JSON.stringify({ parse: 0, url: "", msg: (extra && extra.msg) || "解析失败，请换线路" });
  var out = { parse: 0, url: url, header: { "User-Agent": UA } };
  out.Header = out.header; // 兼容
  var low = url.toLowerCase().split("?")[0];
  if (low.indexOf(".m3u8") >= 0 || low.indexOf("/m3u8/") >= 0) out.format = "application/vnd.apple.mpegurl";
  else if (low.indexOf(".mpd") >= 0) out.format = "application/dash+xml";
  else if (low.indexOf(".mp4") >= 0 || low.indexOf("/mp4") >= 0) out.format = "video/mp4";
  if (extra && extra.sniff) out.parse = 1;
  return JSON.stringify(out);
}

/* ============================ 六个路由 ============================ */
function init() {
  for (var k in pageCache) if (pageCache.hasOwnProperty(k)) delete pageCache[k];
  for (var k in playCache) if (playCache.hasOwnProperty(k)) delete playCache[k];
  // 版本自证
  console.log("[飞快TV] " + VERSION + " init");
  return true;
}

// 版本自证：给本页第 1 条卡片角标追加版本号
function stampVersion(items) {
  if (items && items.length) {
    var r = items[0].vod_remarks || "";
    items[0].vod_remarks = (r ? r + " · " : "") + VERSION;
  }
  return items;
}

async function home(filter) {
  try {
    var classes = SITE.classes.slice();
    var filters = {};
    classes.forEach(function (c) {
      filters[c.type_id] = [
        { key: "year", name: "年份", value: SITE.filterYears.map(function (y) { return { n: y || "全部", v: y }; }) },
        { key: "area", name: "地区", value: SITE.filterAreas.map(function (a) { return { n: a || "全部", v: a }; }) }
      ];
    });
    // 首页不带推荐（homeVod 空）
    return JSON.stringify({ class: classes, filters: filters });
  } catch (e) {
    return JSON.stringify({ class: SITE.classes, filters: {} });
  }
}

async function homeVod() {
  // 按契约：不返回推荐列表
  return JSON.stringify({ list: [] });
}

async function category(tid, pg, filter, extend) {
  var page = parseInt(pg, 10) || 1;
  try {
    // 兼容中文分类名/序号
    var typeId = tid;
    if (!/^\d+$/.test(tid)) {
      for (var i = 0; i < SITE.classes.length; i++) {
        if (SITE.classes[i].type_name === tid) { typeId = SITE.classes[i].type_id; break; }
        if (String(i + 1) === tid) { typeId = SITE.classes[i].type_id; break; }
      }
    }
    var path = buildCategoryPath(typeId, page, extend);
    var html = await httpGet(path, { cache: true });
    var items = stampVersion(parsePosterList(html, {}));
    var pageCount = parsePageCount(html, "category");
    if (pageCount < page) pageCount = page;
    return JSON.stringify({
      page: page,
      pagecount: pageCount,
      limit: PAGE_SIZE,
      total: items.length + (pageCount - page) * PAGE_SIZE,
      list: items
    });
  } catch (e) {
    return JSON.stringify({ page: page, pagecount: 1, limit: PAGE_SIZE, total: 0, list: [] });
  }
}

async function detail(id) {
  try {
    var path = buildDetailPath(id);
    if (!path) return JSON.stringify({ list: [] });
    var html = await httpGet(path, { cache: true });
    if (!html || html.length < 200) return JSON.stringify({ list: [] });

    var videoId = path.match(/\/voddetail\/(\d+)\.html/);
    videoId = videoId ? videoId[1] : "";

    var fields = parseDetailFields(html, videoId);
    var lines = parseDetailSources(html, videoId);
    if (!lines) lines = parseDetailLinesOld(html);

    var vod = {
      vod_id: fields.vod_id,
      vod_name: fields.vod_name || "未知影片",
      vod_pic: fields.vod_pic,
      vod_year: fields.vod_year,
      vod_remarks: fields.vod_remarks,
      vod_content: fields.vod_content,
      vod_actor: fields.vod_actor,
      vod_director: fields.vod_director,
      vod_play_from: lines.from,
      vod_play_url: lines.url
    };
    return JSON.stringify({ list: [vod] });
  } catch (e) {
    return JSON.stringify({ list: [] });
  }
}

async function play(flag, id) {
  try {
    var raw = Array.isArray(id) ? (id[0] || "") : (id || "");
    raw = String(raw).trim();
    if (!raw) return playResult("", { msg: "缺少播放地址" });

    // 若已经是直链 m3u8，直接回
    if (/^https?:\/\//i.test(raw) && (/\.m3u8($|\?)/i.test(raw) || /\/m3u8\//i.test(raw))) {
      return playResult(raw);
    }

    var path = /^https?:\/\//i.test(raw) ? pathWithQuery(raw.split("#")[0]) : raw;
    var html = await httpGet(path, { cache: true, play: true });
    if (!html) return playResult("", { msg: "播放页获取失败" });

    // 1) player_aaaa
    var pa = parsePlayerAaaa(html);
    if (pa && pa.url) {
      var real = decodePlayUrl(pa.url, pa.encrypt);
      if (real) {
        // 可能是站内代理 /m3u8/...
        if (real.charAt(0) === "/") real = activeHost + real;
        return playResult(real);
      }
    }

    // 2) 页面内直接 m3u8
    var m3 = html.match(/https?:\/\/[^\s"'<>]+\.m3u8[^\s"'<>]*/);
    if (m3) return playResult(m3[0]);

    // 3) iframe
    var iframe = html.match(/<iframe[^>]+src=["']([^"']+)["']/i);
    if (iframe) {
      var src = iframe[1].trim();
      if (src.indexOf("//") === 0) src = "https:" + src;
      return playResult(src, { sniff: true });
    }

    // 4) 兜底嗅探
    return playResult(activeHost + path, { sniff: true });
  } catch (e) {
    return playResult("", { msg: "播放解析异常" });
  }
}

async function search(wd, quick, pg) {
  var page = parseInt(pg, 10) || 1;
  var kw = String(wd == null ? "" : wd).trim();
  if (!kw) return JSON.stringify({ page: page, pagecount: 1, limit: PAGE_SIZE, total: 0, list: [] });

  try {
    var path = buildSearchPath(kw, page);
    var html = await httpGet(path, { cache: true });

    if (!html) {
      // 请求失败：返回诊断卡
      return JSON.stringify({
        page: page,
        pagecount: 1,
        limit: PAGE_SIZE,
        total: 1,
        list: [{ vod_id: "/voddetail/0.html", vod_name: "飞快TV：搜索请求失败", vod_remarks: "网络/域名异常", vod_content: "请求 " + path + " 失败，请稍后重试或切换域名", vod_play_from: "", vod_play_url: "" }]
      });
    }
    var items = stampVersion(parseSearchList(html));
    var pageCount = parsePageCount(html, "search");
    if (pageCount < page) pageCount = page;
    if (!items.length) {
      // 真正无结果
      return JSON.stringify({ page: page, pagecount: pageCount, limit: PAGE_SIZE, total: 0, list: [] });
    }
    return JSON.stringify({
      page: page,
      pagecount: pageCount,
      limit: PAGE_SIZE,
      total: items.length + (pageCount - page) * PAGE_SIZE,
      list: items
    });
  } catch (e) {
    return JSON.stringify({
      page: page,
      pagecount: 1,
      limit: PAGE_SIZE,
      total: 1,
      list: [{ vod_id: "/voddetail/0.html", vod_name: "飞快TV：搜索异常", vod_remarks: "解析错误", vod_content: String(e), vod_play_from: "", vod_play_url: "" }]
    });
  }
}

/* ============================ 导出 ============================ */
export function __jsEvalReturn() {
  return { init, home, homeVod, category, detail, play, search };
}