/*
 * App 端 cat 源（QuickJS 契约）——农民影视（站点：旺旺影视 vip.wwgz.cn:5200，wap3 模板）
 * 精简版：只保留本站点用得上的解析与路由，去掉 MacCMS 通用多级回退引擎。
 *
 * 站点要点（2026-12-02 实测）：
 *   列表   /vod-list-id-{tid}-pg-{pg}.html          服务端分页，30 条/页
 *   详情   /vod-detail-id-{id}.html                 线路 #leftTabBox>.hd>li，剧集 #leftTabBox>.bd>.numList（站点倒序）
 *   播放   /vod-play-id-{id}-src-{S}-num-{M}.html   播放页 mac_url 带全部线路直链：
 *                                                     线路之间用 $$$ 分隔、线路内用 # 分隔，按 -src-/-num- 精确取本集
 *   地图   /vod-map.html                            搜索索引（站点搜索接口已停用）
 *   筛选   /vod-list-id-{tid}-pg-{pg}-order--by-{order}-class-0-year-{year}-letter--area--lang-.html
 *
 * 契约要点：六路由全部返回 JSON 字符串；引擎无 URL/fetch/TextEncoder（地址用纯 JS 拼接）；
 *           play 带 HLS format；播放头只给 User-Agent（带 Referer 会被部分 CDN 判盗链 403）。
 */

const SITE = {
  "name": "农民影视",
  "hosts": [
    "https://vip.wwgz.cn:5200"
  ],
  "classes": [
    {
      "type_id": "12",
      "type_name": "国产剧"
    },
    {
      "type_id": "4",
      "type_name": "动漫"
    },
    {
      "type_id": "1",
      "type_name": "电影"
    },
    {
      "type_id": "2",
      "type_name": "电视剧"
    },
    {
      "type_id": "3",
      "type_name": "综艺"
    },
    {
      "type_id": "26",
      "type_name": "短剧"
    }
  ],
  "urls": {
    "list": "/vod-list-id-{tid}-pg-{pg}.html",
    "search": "/index.php?m=vod-search",
    "detail": "/vod-detail-id-{id}.html",
    "play": "/vod-play-id-{id}-src-{src}-num-{num}.html",
    "map": "/vod-map.html"
  },
  "filter_year_limit": 25,
  "paging": "server",
  "play_data": "mac_url",
  "site": "wap3",
  "search_pages": 1,
  "re": {
    "detail_href": "/vod-detail-id-\\d+\\.html",
    "detail_id": "vod-detail-id-([\\d]+)\\.html",
    "episode": "/vod-play-id-\\d+-src-\\d+-num-\\d+\\.html",
    "title": "<h1[^>]*\\bclass=[\"']title[\"'][^>]*>\\s*<a[^>]*>([^<]{1,60})</a>"
  }
};

const UA = 'Mozilla/5.0 (Linux; Android 13; SM-S9080) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const TIMEOUT = 25000;
const RETRY = 3;                 // 单域重试次数（影视站普遍抖，重试一次基本都能回来）
const PAGE_SIZE = 30;            // App 侧分页条数（本地分页时用）
const MIME_HLS = 'application/vnd.apple.mpegurl';
const INDEX_TTL = 300000;        // 页面缓存 5 分钟

let activeHost = SITE.hosts[0];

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

function cleanTitle(s) {
  let t = String(stripTags(s == null ? '' : s));
  t = t.replace(/[\s　|｜\-—_、,，]+$/g, '');
  t = t.replace(/(免费在线观看全集|在线免费观看|免费观看全集|完整版免费在线观看|完整版在线观看|高清在线观看|免费观看|在线观看|高清在线|免费看高清|免费看|完整版)$/g, '');
  t = t.replace(/[\s　|｜\-—_、,，]+$/g, '');
  return t;
}

function siteHeaders(url) {
  return {
    'User-Agent': UA,
    Referer: originOf(url),
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9',
  };
}

const pageCache = {};              // 页面缓存（key = 完整 URL）

async function httpGet(url) {
  try {
    const resp = await req(url, { method: 'GET', headers: siteHeaders(url), timeout: TIMEOUT });
    if (resp && typeof resp.content === 'string') return resp.content;
  } catch (e) {}
  return '';
}

async function getPage(pathOrUrl) {
  const isFull = /^https?:\/\//i.test(pathOrUrl);
  const rel = pathOrUrl.charAt(0) === '/' ? pathOrUrl : '/' + pathOrUrl;   // 路径必须以 / 开头
  let url = isFull ? pathOrUrl : activeHost + rel;
  if (/^https?:\/\//i.test(pathOrUrl)) {
    try {
      const resp = await req(url, { method: 'GET', headers: siteHeaders(url), timeout: TIMEOUT });
      return resp && typeof resp.content === 'string' ? resp.content : '';
    } catch (e) { return ''; }
  }
  const hit = pageCache[url];
  if (hit && Date.now() - hit.t < INDEX_TTL) return hit.html;
  let html = '';
  const hosts = [activeHost];
  for (let i = 0; i < SITE.hosts.length; i++) if (SITE.hosts[i] !== activeHost) hosts.push(SITE.hosts[i]);
  for (let h = 0; h < hosts.length; h++) {
    let body = '';
    for (let t = 0; t < RETRY && !body; t++) body = await httpGet(hosts[h] + rel);
    if (body) { html = body; activeHost = hosts[h]; url = hosts[h] + rel; break; }
  }
  if (html) pageCache[url] = { t: Date.now(), html: html };
  return html;
}

function parseWap3Badge(block) {
  let remark = '';
  const sb = block.match(/<span[^>]*class=["'][^"']*sBottom[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
  if (sb) {
    const inner = sb[1];
    const em = inner.match(/<em[^>]*>([\s\S]*?)<\/em>/i);
    let txt = stripTags(em ? inner.replace(em[0], '') : inner).trim();
    const score = em ? stripTags(em[1]).trim() : '';
    const sc = parseFloat(score);
    if (txt) remark = txt;
    if (score && isFinite(sc) && sc > 0) remark = remark ? remark + ' ' + score : score;
  }
  if (!remark) {
    const ci = block.match(/<span[^>]*class=["'][^"']*covericon[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
    if (ci) remark = stripTags(ci[1]).trim();
  }
  return remark;
}

function parseWap3Vods(html) {
  const out = [];
  if (!html) return out;
  const scoreById = {};
  const idxById = {};
  let strong = 0;
  const liRe = /<li\b[^>]*>([\s\S]*?)<\/li>/g;
  let m;
  while ((m = liRe.exec(html)) !== null) {
    const blk = m[1];
    const a = blk.match(/<a\b[^>]*href=["']([^"']*\/vod-detail-id-\d+\.html)["']/i);
    if (!a) continue;
    const idM = a[1].match(/vod-detail-id-(\d+)\.html/);
    if (!idM) continue;
    // 片名：.sTit 优先，其次 <a title="…">
    let name = '';
    const st = blk.match(/<span[^>]*class=["'][^"']*sTit[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
    if (st) name = cleanTitle(st[1]);
    if (!name) {
      const ta = blk.match(/<a\b[^>]*title=["']([^"']+)["']/i);
      if (ta) name = cleanTitle(ta[1]);
    }
    if (!name) continue;
    // 同一影片可能同时出现在轮播大图与列表卡片里，取信息更全的那份
    // （轮播图没有 sTit/sBottom/sDes，副标题会丢）
    const score = (st ? 4 : 0) + (/sBottom/.test(blk) ? 2 : 0) + (/sDes/.test(blk) ? 1 : 0);
    if (idxById[idM[1]] !== undefined) {
      if (score <= scoreById[idM[1]]) continue;
      out[idxById[idM[1]]] = null;          // 用信息更全的卡片替换轮播图
    }
    scoreById[idM[1]] = score;
    idxById[idM[1]] = out.length;
    if (st) strong++;
    // 封面
    let pic = '';
    const img = blk.match(/<img\b[^>]*>/i);
    if (img) {
      const c = img[0].match(/data-echo=["']([^"']+)["']/) || img[0].match(/data-src=["']([^"']+)["']/) ||
                img[0].match(/src=["']([^"']+)["']/);
      if (c && c[1]) pic = c[1];
    }
    if (pic) pic = decodeEntities(resolveUrl(activeHost + '/', pic));
    // 副标题（卡片角标）+ 主演
    const vod = { vod_id: idM[1], vod_name: name, vod_pic: pic, vod_remarks: parseWap3Badge(blk), vod_content: '' };
    if (st) vod._strong = true;
    const des = blk.match(/<span[^>]*class=["'][^"']*sDes[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
    if (des) {
      let t = stripTags(des[1]).trim();
      if (/^主演[:：]/.test(t)) t = t.replace(/^主演[:：]\s*/, '');
      if (t) vod.vod_content = t.slice(0, 200);
    }
    out.push(vod);
  }
  const res = [];
  for (let i = 0; i < out.length; i++) if (out[i]) res.push(out[i]);
  // 页面里有正式卡片（.sTit）就只留正式卡片：轮播大图没有副标题/主演
  if (!strong) return res;
  const keep = [];
  for (let i = 0; i < out.length; i++) if (out[i] && out[i]._strong) keep.push(out[i]);
  for (let i = 0; i < keep.length; i++) delete keep[i]._strong;
  return keep;
}

function parseWap3Map(html) {
  const out = [];
  if (!html) return out;
  const seen = {};
  const re = /<a\b[^>]*href=["']\/vod-detail-id-(\d+)\.html["'][^>]*>([^<]{1,80})<\/a>\s*<span>([^<]{1,40})<\/span>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const id = m[1];
    const name = cleanTitle(m[2]);
    if (!name || seen[id]) continue;
    seen[id] = true;
    const tag = stripTags(m[3]).trim();
    out.push({ vod_id: id, vod_name: name, vod_pic: '', vod_remarks: tag.replace(/\//g, ' · '), vod_content: '' });
  }
  return out;
}

function parseMapYears(html) {
  const out = [];
  if (!html) return out;
  const seen = {};
  const re = /<span>[^<]*\/(\d{4})<\/span>/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const y = m[1];
    if (seen[y]) continue;
    seen[y] = true;
    out.push(y);
  }
  out.sort(function (a, b) { return parseInt(b, 10) - parseInt(a, 10); });
  const limit = Math.max(1, Number(SITE.filter_year_limit || 25));
  return out.slice(0, limit);
}

function parseYearOptions(html) {
  const out = [];
  if (!html) return out;
  const seen = {};
  const re = /year-(\d{4})/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const y = m[1];
    if (seen[y]) continue;
    seen[y] = true;
    out.push(y);
  }
  out.sort(function (a, b) { return parseInt(b, 10) - parseInt(a, 10); });
  const limit = Math.max(1, Number(SITE.filter_year_limit || 20));
  return out.slice(0, limit);
}

function parseWap3Lines(html) {
  if (!html) return null;
  const boxAt = html.indexOf('leftTabBox');
  if (boxAt < 0) return null;
  const hdAt = html.indexOf('class="hd"', boxAt);
  const bdAt = html.indexOf('class="bd"', boxAt);
  // 线路名
  const names = [];
  if (hdAt >= 0 && (bdAt < 0 || hdAt < bdAt)) {
    const head = html.slice(hdAt, bdAt > 0 ? bdAt : hdAt + 3000);
    const aRe = /<a\b[^>]*>([\s\S]*?)<\/a>/gi;
    let am;
    while ((am = aRe.exec(head)) !== null) {
      const label = stripTags(am[1]).trim();
      if (label) names.push(label);
    }
  }
  // 剧集
  const body = bdAt >= 0 ? html.slice(bdAt) : html.slice(boxAt);
  const blocks = [];
  const listRe = /<div\b[^>]*class=["'][^"']*numList[^"']*["'][^>]*>([\s\S]*?)<\/ul>/gi;
  let lm;
  while ((lm = listRe.exec(body)) !== null) {
    const ul = lm[1];
    const eps = [];
    const aRe2 = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let am2;
    while ((am2 = aRe2.exec(ul)) !== null) {
      const href = am2[1];
      if (href.indexOf('javascript:') === 0) continue;
      const sm = href.match(/-src-(\d+)-/);
      const nm2 = href.match(/-num-(\d+)\.html/);
      const label = stripTags(am2[2]).trim();
      if (!label) continue;
      eps.push({
        src: sm ? sm[1] : '1',
        num: nm2 ? parseInt(nm2[1], 10) : (eps.length + 1),
        name: label,
        href: resolveUrl(activeHost + '/', href)
      });
    }
    if (eps.length) blocks.push(eps);
  }
  if (!blocks.length) return null;
  const from = [];
  const urls = [];
  for (let i = 0; i < blocks.length; i++) {
    const eps = blocks[i].slice().sort(function (a, b) { return a.num - b.num; });   // 站点倒序 -> 正序
    from.push(names[i] || ('线路' + (i + 1)));
    urls.push(eps.map(function (e) { return e.name + '$' + e.href; }).join('#'));
  }
  return { from: from.join('$$$'), url: urls.join('$$$') };
}

function parseWap3Play(html, src, num) {
  if (!html) return '';
  const m = html.match(/mac_url\s*=\s*'([\s\S]*?)'/);
  if (!m || !m[1]) return '';
  const raw = String(m[1]).replace(/\\'/g, "'");
  const lineArr = raw.split('$$$');
  const si = Math.max(0, (Number(src) || 1) - 1);
  const line = lineArr[si] || lineArr[0] || '';
  const eps = line.split('#');
  const pick = function (ep) {
    const at = ep.indexOf('$');
    if (at < 0) return '';
    const u = ep.slice(at + 1).trim();
    return /^https?:\/\//i.test(u) ? u : '';
  };
  const want = Number(num) || 1;
  // 先按集号匹配（第M集）
  for (let i = 0; i < eps.length; i++) {
    const at = eps[i].indexOf('$');
    if (at < 0) continue;
    const label = eps[i].slice(0, at);
    const n = label.match(/(\d+)\s*集/);
    if (n && parseInt(n[1], 10) === want) {
      const u = pick(eps[i]);
      if (u) return u;
    }
  }
  // 兜底：按序号
  const u = pick(eps[Math.min(Math.max(want - 1, 0), eps.length - 1)] || '');
  return u;
}

function parseWap3Detail(html) {
  const vod = { vod_id: '', vod_name: '', vod_pic: '', vod_remarks: '', vod_content: '', vod_year: '', vod_actor: '', vod_director: '' };
  if (!html) return vod;
  // 片名：页头还有 <h1 class="type-title">分类名</h1>，必须按 class 词元精确取 title
  let nameInner = '';
  let fallbackInner = '';
  const h1Re = /<h1\b([^>]*)>([\s\S]*?)<\/h1>/gi;
  let hm;
  while ((hm = h1Re.exec(html)) !== null) {
    const cm = (hm[1] || '').match(/class=["']([^"']*)["']/i);
    const tokens = cm ? String(cm[1]).split(/\s+/) : [];
    if (tokens.indexOf('title') >= 0) { nameInner = hm[2] || ''; break; }
    if (!fallbackInner) fallbackInner = hm[2] || '';
  }
  if (!nameInner) nameInner = fallbackInner;
  if (nameInner) vod.vod_name = cleanTitle(nameInner);
  if (!vod.vod_name) {
    const ta = html.match(/<a\b[^>]*href=["'][^"']*\/vod-detail-id-\d+\.html["'][^>]*title=["']([^"']+)["']/i);
    if (ta) vod.vod_name = cleanTitle(ta[1]);
  }
  // 封面：page-hd 里的 img
  const pd = html.match(/class=["'][^"']*page-hd[^"']*["'][\s\S]{0,600}?<img\b[^>]*>/i);
  if (pd) {
    const c = pd[0].match(/data-echo=["']([^"']+)["']/) || pd[0].match(/data-src=["']([^"']+)["']/) ||
              pd[0].match(/src=["']([^"']+)["']/);
    if (c && c[1]) vod.vod_pic = decodeEntities(resolveUrl(activeHost + '/', c[1]));
  }
  if (!vod.vod_pic) {
    const im = html.match(/<img\b[^>]*>/i);
    if (im) {
      const c = im[0].match(/data-echo=["']([^"']+)["']/) || im[0].match(/data-src=["']([^"']+)["']/) ||
                im[0].match(/src=["']([^"']+)["']/);
      if (c && c[1] && usableUrl(c[1])) vod.vod_pic = decodeEntities(resolveUrl(activeHost + '/', c[1]));
    }
  }
  // desc_item：状态 / 主演 / 导演 / 更新日期 / 年代
  const items = html.match(/<div\b[^>]*class=["']desc_item["'][^>]*>([\s\S]*?)<\/div>/gi) || [];
  for (let i = 0; i < items.length; i++) {
    const raw = stripTags(items[i]).trim();
    const at = raw.search(/[:：]/);
    if (at < 0) continue;
    const key = raw.slice(0, at).replace(/[\s　]/g, '');
    const val = raw.slice(at + 1).trim();
    if (!val) continue;
    if (key === '状态' && !vod.vod_remarks) vod.vod_remarks = val;              // 副标题
    else if (key === '年代' && !vod.vod_year) vod.vod_year = val.match(/\d{4}/) ? val.match(/\d{4}/)[0] : val;
    else if (key === '主演' && !vod.vod_actor) vod.vod_actor = val;
    else if (key === '导演' && !vod.vod_director) vod.vod_director = val;
    else if ((key === '地区' || key === '区域' || key === '产地') && !vod.vod_area) vod.vod_area = val;
  }
  // 简介：<article class="detail-con"> … <p>简介：xxx</p>
  const art = html.match(/<article[^>]*class=["'][^"']*detail-con[^"']*["'][^>]*>([\s\S]*?)<\/article>/i);
  if (art) {
    const p = art[1].match(/<p\b[^>]*>([\s\S]*?)<\/p>/i);
    let txt = stripTags(p ? p[1] : art[1]).trim();
    txt = txt.replace(/^简\s*介\s*[:：]?\s*/, '');        // 去掉「简 介：」
    const ci = txt.indexOf('：');
    if (ci >= 0 && ci < 12) txt = txt.slice(ci + 1).trim();
    const ci2 = txt.indexOf(':');
    if (ci2 >= 0 && ci2 < 12) txt = txt.slice(ci2 + 1).trim();
    if (txt) vod.vod_content = txt.slice(0, 500);
  }
  if (!vod.vod_content) {
    const meta = html.match(/<meta[^>]+(?:name|property)=["'](?:description|og:description)["'][^>]+content=["']([^"']{10,600})/i);
    if (meta) vod.vod_content = stripTags(meta[1]).slice(0, 500);
  }
  return vod;
}

// 兜底列表解析：站点改版（卡片结构变了）时按详情链接 + title 属性取片名
function fallbackVods(html) {
  const out = [];
  if (!html) return out;
  const seen = {};
  const re = /<a\b([^>]*href=["'][^"']*\/vod-detail-id-\d+\.html["'][^>]*)>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const attrs = m[1];
    const idM = attrs.match(/vod-detail-id-(\d+)\.html/);
    if (!idM || seen[idM[1]]) continue;
    const ta = attrs.match(/title=["']([^"']+)["']/i);
    let name = ta ? cleanTitle(ta[1]) : '';
    if (!name) {
      const end = html.indexOf('</a>', m.index);
      const inner = end > 0 ? html.slice(m.index, end) : '';
      const st = inner.match(/<span[^>]*class=["'][^"']*sTit[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
      name = cleanTitle(st ? st[1] : stripTags(inner));
    }
    if (!name) continue;
    seen[idM[1]] = true;
    out.push({ vod_id: idM[1], vod_name: name, vod_pic: '', vod_remarks: '', vod_content: '' });
  }
  return out;
}

// 列表入口：优先 wap3 卡片结构，取不到再走兜底
function parseVods(html) {
  const w = parseWap3Vods(html);
  if (w.length) return w;
  return fallbackVods(html);
}

// 兜底片名：og:title -> <title>
function fallbackTitle(html) {
  const og = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']{1,60})["']/i);
  if (og) return cleanTitle(og[1]);
  const t = html.match(/<title>([^<]{1,80})<\/title>/i);
  if (t) return cleanTitle(t[1]).replace(/[\u300a\u300b]/g, '').replace(/\u5168\u96c6.*$/, '').replace(/\s*[-\u50c0|].*$/, '').trim();
  return '';
}

function init(cfg) {
  for (const k in pageCache) if (Object.prototype.hasOwnProperty.call(pageCache, k)) delete pageCache[k];
  return true;
}

async function home(filter) {
  try {
    const classes = SITE.classes.slice();
    // 站点自带「排序 / 年份」筛选：分类页导航里就有 year-YYYY 链接
    let years = [];
    if (SITE.urls.map) {
      try { years = parseMapYears(await getPage(SITE.urls.map)); } catch (e) {}
    }
    if (!years.length) {
      try { years = parseYearOptions(await getPage(listUrl(classes[0].type_id, 1))); } catch (e) {}
    }
    if (!years.length) {
      const now = new Date().getFullYear();
      for (let y = now; y >= now - 11; y--) years.push(String(y));
    }
    const orderValue = [{ n: '最新', v: 'time' }, { n: '最热', v: 'hits' }, { n: '评分', v: 'score' }];
    const yearValue = [{ n: '全部', v: '' }];
    for (let i = 0; i < years.length; i++) yearValue.push({ n: years[i], v: years[i] });
    const filters = {};
    for (let i = 0; i < classes.length; i++) {
      filters[classes[i].type_id] = [
        { name: '排序', key: 'order', init: 'time', value: orderValue },
        { name: '年份', key: 'year', init: '', value: yearValue }
      ];
    }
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

function listUrl(tid, pg, extend) {
  const p = pageOf(pg);
  const off = Number(SITE.pg_offset || 0);
  const ex = extend || {};
  const order = String(ex.order != null && ex.order !== undefined ? ex.order : (ex['排序'] || '')).trim();
  const year = String(ex.year != null && ex.year !== undefined ? ex.year : (ex['年份'] || '')).trim();
  // 带筛选：站点的筛选 URL 形如 /vod-list-id-2-pg-1-order--by-hits-class-0-year-2019-letter--area--lang-.html
  if (order || year) {
    return '/vod-list-id-' + enc(tid) + '-pg-' + String(p + off) +
      '-order--by-' + (order || 'time') + '-class-0-year-' + (year || '0') + '-letter--area--lang-.html';
  }
  if (SITE.paging === 'local') return SITE.urls.list.replace('{tid}', enc(tid)).replace('{pg}', String(p + off));
  if (p <= 1) return SITE.urls.list.replace('{tid}', enc(tid)).replace('{pg}', String(1 + off));
  if (SITE.urls.list_p) return SITE.urls.list_p.replace('{tid}', enc(tid)).replace('{pg}', String(p + off));
  return SITE.urls.list.replace('{tid}', enc(tid)).replace('{pg}', String(p + off));
}

async function category(tid, pg, filter, extend) {
  const page = pageOf(pg);
  try {
    const url = listUrl(tid, page, extend);
    let html = await getPage(url);
    let items = parseVods(html);
    // 筛选组合把页面打成空时，回退到不带筛选的地址，避免分类白屏
    if (!items.length) {
      const plain = SITE.urls.list.replace('{tid}', enc(tid)).replace('{pg}', String(page + Number(SITE.pg_offset || 0)));
      if (url !== plain) {
        html = await getPage(plain);
        items = parseVods(html);
      }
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
    const vod = parseWap3Detail(html);
    if (!vod.vod_name) vod.vod_name = fallbackTitle(html);
    const lines = parseWap3Lines(html) || { from: '默认', url: '' };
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
    // 旺旺影视(wap3)：mac_url 里带全部线路直链，按 -src-/-num- 精确取本集
    const pm = path.match(/-src-(\d+)-num-(\d+)\.html/);
    if (pm) {
      const direct = parseWap3Play(html, parseInt(pm[1], 10), parseInt(pm[2], 10));
      if (direct) return playResult(direct);
    }
    // 兜底：页面里直接找 m3u8 / iframe；都没有就把播放页交给 App 嗅探
    const m3 = html.match(/https?:\/\/[^\s"']+\.m3u8[^\s"']*/);
    if (m3) return playResult(m3[0]);
    const iframe = html.match(/<iframe[^>]+src=["']([^"']+)["']/i);
    if (iframe) {
      const src2 = iframe[1].charAt(0) === '/' ? activeHost + iframe[1] : iframe[1];
      return playResult(src2, { sniff: true });
    }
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
    // 站点搜索模板已停用（vod_search.html 缺失）：首页 + 各分类页本地索引兜底
    const pages = [];
    try { pages.push(await getPage('/')); } catch (e) {}
    const classes = SITE.classes;
    const depth = Math.max(1, Number(SITE.search_pages || 2));
    const all = [];
    // 站点地图：一次请求几百条片名（老片也能搜到）
    const mapItems = [];
    if (SITE.urls.map) {
      try {
        const mh = await getPage(SITE.urls.map);
        if (mh) {
          const mi = parseWap3Map(mh);
          for (let i = 0; i < mi.length; i++) mapItems.push(mi[i]);
        }
      } catch (e) {}
    }
    for (let i = 0; i < classes.length; i++) {
      for (let p = 1; p <= depth; p++) {
        try { const hp = await getPage(listUrl(classes[i].type_id, p)); if (hp) all.push(hp); } catch (e) {}
      }
    }
    const seen = {};
    for (const h of pages) {
      for (const v of parseVods(h)) if (!seen[v.vod_id]) { seen[v.vod_id] = true; items.push(v); }
    }
    for (let i = 0; i < all.length; i++) {
      for (const v of parseVods(all[i])) if (!seen[v.vod_id]) { seen[v.vod_id] = true; items.push(v); }
    }
    // 地图里的片名补进索引（列表页没覆盖到的老片）
    for (let i = 0; i < mapItems.length; i++) {
      const v = mapItems[i];
      if (!seen[v.vod_id]) { seen[v.vod_id] = true; items.push(v); }
    }
    const needle = keyword.replace(/\s+/g, '').toLowerCase();
    const hits = items.filter(function (v) {
      return String(v.vod_name || '').replace(/\s+/g, '').toLowerCase().indexOf(needle) >= 0;
    });
    items = hits;
  }
  if (!items.length) {
    items = [{
      vod_id: '旺旺影视-搜索',
      vod_name: '未找到「' + keyword + '」',
      vod_remarks: '换个关键词',
      vod_content: '本站搜索接口已停用，仅能检索首页与各分类前几页的数据；可缩短关键词或直接到分类里翻找。'
    }];
  }
  const pageCount = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const list = page <= pageCount ? items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE) : [];
  return JSON.stringify({ page: page, pagecount: Math.max(pageCount, page), limit: PAGE_SIZE, total: items.length, list: list });
}

export function __jsEvalReturn() {
  return { init, home, homeVod, category, detail, play, search };
}
