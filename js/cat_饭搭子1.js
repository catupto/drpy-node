/**
 * 猫源 · 饭搭子（fdzys.net）
 * ------------------------------------------------------------------
 * 站点结构（mizhiady 模板 / MacCMS v10 变体）：
 *   列表  /vodtype/{tid}.html        本地分页（整页拉回后切片）
 *   详情  /{id}                      两套模板：title_name（电影）/ vod-detailll（剧·动漫）
 *   剧集  详情页 #playlistN .tab-pane[data-sid] → .listitem a
 *   播放  /{id}/{ep} 页面内 var player_aaaa={flag,encrypt,url}
 *   搜索  /index.php/ajax/suggest?mid=1&wd=   （/search 页只渲染「热门搜索」）
 *
 * 契约：六个路由全部返回 JSON 字符串；vod_play_from / vod_play_url 必须是 string。
 * 版本：fdzys v4.0.0-20261201（性能优化 + 代码精简）
 */

const SITE = {
  name: '饭搭子',
  hosts: ['https://fdzys.net', 'https://fdzys.com'],
  classes: [
    { type_id: 'movie', type_name: '电影' },
    { type_id: 'tv', type_name: '电视剧' },
    { type_id: 'dongman', type_name: '动漫' },
    { type_id: 'zongyi', type_name: '综艺' },
    { type_id: 'tiyu', type_name: '体育' },
    { type_id: 'duanju', type_name: '短剧' }
  ],
  urls: {
    list: '/vodtype/{tid}.html',
    search: '/search?wd={kw}&page={pg}',
    search_suggest: '/index.php/ajax/suggest?mid=1&wd={kw}',
    detail: '/{id}'
  },
  paging: 'local',
  play_data: 'player_aaaa'
};

const UA = 'Mozilla/5.0 (Linux; Android 13; SM-S9080) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const TIMEOUT = 8000;      // 站点正常 5~6s，8s 足够，超时后立刻换备用域名
const PLAY_TIMEOUT = 6000; // 播放页是「点了就等」的场景，超时更短、失败快速兜底
const PAGE_SIZE = 30;
const TTL = 300000;        // 页面缓存 5 分钟
const PLAY_TTL = 60000;    // 播放页缓存 1 分钟
const VERSION = 'fdzys v4.0.0-20261201';

let activeHost = SITE.hosts[0];

/* ============================== 基础工具 ============================== */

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
  for (var i = 0; i < 3; i++) { var d = decodeEntities(t); if (d === t) break; t = d; }
  return t.replace(/\s{2,}/g, ' ').trim();
}

function cleanTitle(s) {
  var t = stripTags(s);
  t = t.replace(/[\s　|｜\-—_、,，]+$/g, '');
  t = t.replace(/(免费在线观看全集|在线免费观看|免费观看全集|完整版免费在线观看|完整版在线观看|高清在线观看|免费观看|在线观看|高清在线|免费看高清|免费看|完整版)$/g, '');
  t = t.replace(/[\s　|｜\-—_、,，]+$/g, '');
  return t;
}

// 站内地址补全：绝对地址原样，站内绝对路径 /xxx 拼域名
function absUrl(rel) {
  var s = String(rel == null ? '' : rel).trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s) || s.indexOf('//') === 0) return s;
  if (s.charAt(0) === '/') return activeHost + s;
  return activeHost + '/' + s;
}

// 只认绝对地址 / 协议相对 / 站内绝对路径；data: 与裸文件名一律不要
function usableUrl(v) {
  var s = String(v == null ? '' : v).trim();
  if (!s || /^data:/i.test(s)) return false;
  if (/^https?:\/\//i.test(s) || /^\/\//.test(s)) return true;
  return s.charAt(0) === '/' && s.charAt(1) !== '/';
}

function pageOf(v) {
  var n = parseInt(v, 10);
  return n > 0 ? n : 1;
}

function enc(v) { return encodeURIComponent(String(v == null ? '' : v)); }

// 是不是「媒体直链」：是就 parse=0 直连；不是（解析页/第三方播放页）交给 App 嗅探
function isMediaUrl(u) {
  var s = String(u == null ? '' : u).toLowerCase();
  if (!/^https?:\/\//i.test(s)) return false;
  if (/\.(m3u8|mp4|flv|mkv|ts|mpd|m4a|mp3|aac)(\?|#|$)/.test(s)) return true;
  if (/\/(m3u8|m3u8s|mp4|flv)(\?|#|$|\/)/.test(s)) return true;
  return false;
}

/* ============================== 请求层 ============================== */

const pageCache = {};
const refreshing = {};
let gzipState = 0;          // 0=未探测 1=引擎自动解压gzip -1=不支持（需退回无压缩请求）
let lastGood = 0;           // 上次成功的域名下标，下次优先用它
const BINARY_MARK = '\u0001';

function siteHeaders(url, useGzip) {
  var h = /^https?:\/\/([^/]+)/i.exec(String(url || ''));
  var o = {
    'User-Agent': UA,
    Referer: (h ? 'https://' + h[1] : activeHost) + '/',
    Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9'
  };
  if (useGzip) o['Accept-Encoding'] = 'gzip';
  return o;
}

// 异步请求。
// 关键：App 的 req() 默认 async:false → OkHttp 同步 execute()，会阻塞 JS 线程，
// 所以 Promise.all / 多域名「竞速」在 req() 上其实是串行。真并发必须走 _http + complete
// （OkHttp enqueue）；老宿主与测试台没有 _http 时退回 req。
function httpGetAsync(url, timeout, useGzip) {
  var ms = timeout || TIMEOUT;
  var full = /^https?:\/\//i.test(url) ? String(url) : absUrl(url);
  var headers = siteHeaders(full, useGzip);
  return new Promise(function (resolve) {
    var done = false;
    function finish(res) {
      if (done) return;
      done = true;
      resolve(res && typeof res === 'object' ? res : { code: '', headers: {}, content: '' });
    }
    try {
      if (typeof _http !== 'function') {
        finish(req(full, { method: 'GET', headers: headers, timeout: ms }));
        return;
      }
      var timer = null;
      if (typeof setTimeout === 'function') {
        timer = setTimeout(function () { finish({ code: '', headers: {}, content: '' }); }, ms + 1500);
      }
      _http(full, {
        method: 'GET', headers: headers, timeout: ms,
        complete: function (res) {
          if (timer) clearTimeout(timer);
          finish(res);
        }
      });
    } catch (e) { finish({ code: '', headers: {}, content: '' }); }
  });
}

// 判断 URL 是否属于本站域名（第三方落地页必须原样请求，不能换域名）
function isSiteUrl(full) {
  var s = String(full || '').toLowerCase();
  for (var i = 0; i < SITE.hosts.length; i++) {
    if (s.indexOf(SITE.hosts[i].replace(/^https?:\/\//i, '')) >= 0) return true;
  }
  return false;
}

// 判断返回内容是不是「没解压的二进制」
// （gzip/zip 魔数、UTF-8 解码失败的替换字符；既无 '<' 也无 '{' 说明既不是 HTML 也不是 JSON）
function looksBinary(body) {
  if (!body) return false;
  var c0 = body.charCodeAt(0), c1 = body.charCodeAt(1);
  if (c0 === 0x1f && c1 === 0x8b) return true;     // gzip 魔数
  if (c0 === 0x50 && c1 === 0x4b) return true;     // zip 魔数 PK
  var bad = 0;
  for (var i = 0; i < body.length && i < 300; i++) if (body.charCodeAt(i) === 0xfffd) bad++;
  if (bad > 30) return true;                       // UTF-8 解码失败的替换字符
  return body.indexOf('<') < 0 && body.indexOf('{') < 0;
}

// 双域名并发竞速：先回先用（慢站瓶颈是 TTFB 不是体积，不要对同一域名反复重试）
// 落败但成功的响应也写入缓存，下次直接命中
function raceFetch(full, timeout) {
  var urls = [];
  if (isSiteUrl(full)) {
    var n = SITE.hosts.length;
    for (var i = 0; i < n; i++) urls.push(full.replace(/^https?:\/\/[^/]+/i, SITE.hosts[(lastGood + i) % n]));
  } else {
    urls.push(full);                       // 第三方解析页（vip.dytt-tvs.com 等）原样请求
  }
  var tasks = [];
  for (var j = 0; j < urls.length; j++) tasks.push(httpGetAsync(urls[j], timeout, gzipState >= 0));
  return new Promise(function (resolve) {
    var left = urls.length, settled = false;
    function done(v) { if (!settled) { settled = true; resolve(v); } }
    tasks.forEach(function (p, i) {
      p.then(function (res) {
        var c = res && typeof res.content === 'string' ? res.content : '';
        if (!c) { if (--left === 0) done(''); return; }
        // 二进制内容：既不当结果、也不进缓存（避免污染后续读取）
        if (looksBinary(c)) {
          if (gzipState === 0) done(BINARY_MARK);
          return;
        }
        if (gzipState === 0) gzipState = 1;
        if (isSiteUrl(full)) lastGood = (lastGood + i) % SITE.hosts.length;
        if (!settled) done(c);
        else pageCache[full] = { t: Date.now(), html: c };   // 落败但成功 → 也进缓存
      }).catch(function () { if (--left === 0) done(''); });
    });
  });
}

async function fetchPage(full, timeout) {
  var r = await raceFetch(full, timeout);
  if (r === BINARY_MARK) {          // 引擎不解压 → 记住结论，用无压缩请求重取一次
    gzipState = -1;
    r = await raceFetch(full, timeout);
  }
  return r;
}

// 后台静默刷新（不 await，用户永远拿到旧内容而不是等待）
function refreshInBg(full) {
  if (refreshing[full]) return;
  refreshing[full] = 1;
  fetchPage(full).then(function (html) {
    if (html) pageCache[full] = { t: Date.now(), html: html };
    delete refreshing[full];
  }).catch(function () { delete refreshing[full]; });
}

// 页面抓取：缓存 + stale-while-revalidate（过期先返回旧内容、后台刷新，感知秒开）
async function getPage(pathOrUrl, ttl, timeout) {
  var s = String(pathOrUrl == null ? '' : pathOrUrl);
  var full = /^https?:\/\//i.test(s) ? s : activeHost + (s.charAt(0) === '/' ? s : '/' + s);
  var hit = pageCache[full];
  if (hit) {
    if (Date.now() - hit.t < (ttl || TTL)) return hit.html;
    refreshInBg(full);
    return hit.html;
  }
  var html = await fetchPage(full, timeout);
  if (html) pageCache[full] = { t: Date.now(), html: html };
  return html;
}

/* ============================== 列表解析 ============================== */

// 卡片副标题：优先「更新到N集 / 全N集 / 全剧集 / 已完结」，兜底「评分 · 清晰度」
function cardRemark(scope) {
  if (!scope) return '';
  var tag = /<div[^>]*class=["'][^"']*\btag text-overflow\b[^"']*["'][^>]*>\s*([^<]{1,40})\s*</.exec(scope);
  var txt = tag ? stripTags(tag[1]).trim() : '';
  if (txt) {
    var m = /更新(?:至)?第?(\d+)集/.exec(txt);
    if (m) return '更新到' + parseInt(m[1], 10) + '集';
    m = /(?:全|已完结.*?全)(\d+)集/.exec(txt);
    if (m) return '全' + parseInt(m[1], 10) + '集';
    m = /^第(\d+)集$/.exec(txt);
    if (m) return '更新到' + parseInt(m[1], 10) + '集';
    if (/^(全剧集|已完结|完结)$/.test(txt)) return txt;
  }
  var parts = [];
  var sc = /<div[^>]*class=["'][^"']*\bscore\b[^"']*["'][^>]*>\s*([\d.]+)\s*</.exec(scope);
  if (sc) parts.push(sc[1] + '分');
  if (txt) parts.push(txt);          // 电影：清晰度 / 上映日期
  return parts.join(' · ');
}

// 列表卡片：只认两种结构 —— content-card 列表卡 与 data-slide-bg 横播卡。
// 分类导航（全部/国产剧…）与推荐位卡片都不含这两种结构，天然被排除。
// href 不绑定域名：fdzys.net 与 fdzys.com 内容同构但页面内链接域名不同，
// 统一把「域名后路径」当 vod_id，域名由 activeHost 统一拼。
function parseVods(html) {
  var out = [], byId = {}, order = [];
  if (!html) return out;
  var PATH_RE = /^(?:movie|tv|dongman|zongyi|tiyu|zuqiu|duanju|meiju|rj|yu-|vod-)[^"']*$/;

  function add(pos, id, name, pic, remark) {
    if (!id || !name) return;
    var old = byId[id];
    if (old) {                                    // 同片多处出现：保留更完整的一份
      if (!old.vod_remarks && remark) old.vod_remarks = remark;
      if (!old.vod_pic && pic) old.vod_pic = pic;
      return;
    }
    var v = { _p: pos, vod_id: id, vod_name: name, vod_pic: pic || '', vod_remarks: remark || '' };
    byId[id] = v;
    order.push(v);
  }

  // 1) 列表卡片 <a ...><div class="content-card">…</div></a>
  var re = /<a[^>]*href=["'](https?:\/\/[^"']+\/(?:movie|tv|dongman|zongyi|tiyu|zuqiu|duanju|meiju|rj|yu-|vod-)[^"']*)["'][^>]*>\s*<div class="content-card">([\s\S]*?)<\/a>/g;
  var m;
  while ((m = re.exec(html)) !== null) {
    var id = m[1].replace(/^https?:\/\/[^/]+\//, '');
    if (!PATH_RE.test(id)) continue;
    var inner = m[2];
    var name = '';
    var alt = /<img[^>]+alt=["']([^"']{1,60})["']/.exec(inner);
    if (alt) name = cleanTitle(alt[1]);
    if (!name) {
      var ti = /<div[^>]*class=["'][^"']*\btitle\b[^"']*["'][^>]*>\s*([^<]{1,60})/.exec(inner);
      if (ti) name = cleanTitle(ti[1]);
    }
    var pic = '';
    var im = /<img[^>]+data-src=["']([^"']+)["']/.exec(inner);
    if (im && usableUrl(im[1])) pic = decodeEntities(absUrl(im[1]));
    add(m.index, id, name, pic, cardRemark(inner));
  }

  // 2) 横播 banner <a ... data-slide-bg="..." title="...">
  var re2 = /<a[^>]*href=["'](https?:\/\/[^"']+\/(?:movie|tv|dongman|zongyi|tiyu|zuqiu|duanju|meiju|rj|yu-|vod-)[^"']*)["'][^>]*data-slide-bg=["']([^"']+)["'][^>]*>/g;
  while ((m = re2.exec(html)) !== null) {
    var id2 = m[1].replace(/^https?:\/\/[^/]+\//, '');
    if (!PATH_RE.test(id2)) continue;
    var nm = /title=["']([^"']{1,60})["']/.exec(m[0]);
    var pic2 = usableUrl(m[2]) ? decodeEntities(absUrl(m[2])) : '';
    add(m.index, id2, nm ? cleanTitle(nm[1]) : '', pic2, '');
  }

  order.sort(function (a, b) { return a._p - b._p; });
  for (var i = 0; i < order.length; i++) delete order[i]._p;
  return order;
}

/* ============================== 详情解析 ============================== */

// 详情页元信息：副标题 / 类型 / 主演 / 导演（兼容 title_name 与 vod-detailll 两套模板）
function detailMeta(html, vod) {
  if (!html || !vod) return;
  var parts = [];
  function push(t) {
    t = String(t == null ? '' : t).replace(/\s+/g, ' ').trim();
    if (t && parts.indexOf(t) < 0) parts.push(t);
  }
  // 清晰度（模板A：<span class="title_ep">HD中字</span>）
  var ep = /<span[^>]*class=["'][^"']*\btitle_ep\b[^"']*["'][^>]*>([^<]{1,20})/.exec(html);
  if (ep) push(stripTags(ep[1]));
  // 类型标签
  var box = /<div[^>]*class=["'][^"']*\btags\b[^"']*["'][^>]*>([\s\S]{0,900}?)<\/div>/.exec(html);
  if (box) {
    var types = [], re2 = /<a[^>]*class=["'][^"']*\btag\b[^"']*["'][^>]*>([^<]{1,20})<\/a>/g, t2;
    while ((t2 = re2.exec(box[1])) !== null) {
      var v = stripTags(t2[1]).trim();
      if (v && types.indexOf(v) < 0) types.push(v);
    }
    if (types.length) { push(types.join(' / ')); vod.type_name = types.join(' / '); }
  }
  // 导演 / 主演
  var dir = /<div[^>]*class=["'][^"']*\bdetail-meta\b[^"']*["'][^>]*>\s*导演[：:]\s*([^<]{1,200})/.exec(html)
        || /<div[^>]*class=["'][^"']*\bname\b[^"']*["'][^>]*>\s*导演[：:]\s*<\/div>\s*([^<]{1,200})/.exec(html);
  if (dir) vod.vod_director = stripTags(dir[1]).trim();
  var act = /<div[^>]*class=["'][^"']*\bdetail-meta\b[^"']*["'][^>]*>\s*主演[：:]\s*([^<]{1,400})/.exec(html)
        || /<div[^>]*class=["'][^"']*\bname\b[^"']*["'][^>]*>\s*主演[：:]\s*<\/div>\s*([^<]{1,400})/.exec(html);
  if (act) vod.vod_actor = stripTags(act[1]).trim();
  // detail-box 短片段（模板A：评分|日期|清晰度|集数）
  var boxRe = /<div[^>]*class=["'][^"']*\bdetail-box\b[^"']*["'][^>]*>([\s\S]{0,900}?)<\/div>/g;
  var bm, scored = false;
  while ((bm = boxRe.exec(html)) !== null) {
    var raw = bm[1].split(/<span[^>]*class=["'][^"']*\bline\b[^"']*["'][^>]*>\s*[|｜]\s*<\/span>/)
      .map(function (x) { return stripTags(x).trim(); })
      .filter(function (x) { return !!x; });
    for (var i = 0; i < raw.length; i++) {
      var t = raw[i];
      if (t.length > 20) continue;                       // 模板B 会抓到整块标题区，丢弃
      if (/^[\d.]+$/.test(t)) { push(t + '分'); scored = true; }
      else if (/共\s*\d+\s*集/.test(t) || /^\d{1,2}月\d{1,2}日$/.test(t) || /HD|高清|国语|粤语|中字|正片|蓝光/.test(t)) push(t);
    }
  }
  // 评分（模板B 的 other-box 里是 <div class="score">8.0</div>）
  if (!scored) {
    var sc = /<div[^>]*class=["'][^"']*\bscore\b[^"']*["'][^>]*>\s*([\d.]+)\s*</.exec(html);
    if (sc) push(sc[1] + '分');
  }
  // 集数不在这里取：全页正则会命中推荐位里别的剧的「共N集」，实际集数由 detail() 用解析出的剧集条数补
  if (parts.length) vod.vod_remarks = parts.join(' · ');
}

function parseDetail(html) {
  var vod = { vod_id: '', vod_name: '', vod_pic: '', vod_remarks: '', vod_content: '' };
  if (!html) return vod;
  var m = /<h1[^>]*>([^<]{1,60})/.exec(html);
  if (m) {
    var raw = String(m[1] || '');
    vod.vod_name = cleanTitle(raw).replace(/\s*[-\u50c0|].*$/, '').trim();
  }
  if (!vod.vod_name) {
    var t = /<title>([^<]{1,60})/.exec(html);
    if (t) vod.vod_name = cleanTitle(t[1]).replace(/\s*[-\u50c0|].*$/, '').trim();
  }
  // 片名尾部年份剥离
  var ym = /[（(]\s*((?:19|20)\d{2})\s*[）)]\s*$/.exec(String(vod.vod_name || ''));
  if (ym) {
    vod.vod_year = ym[1];
    vod.vod_name = vod.vod_name.replace(/[（(]\s*(?:19|20)\d{2}\s*[）)]\s*$/, '').trim();
  }
  detailMeta(html, vod);
  // 封面
  var og = /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i.exec(html);
  if (og && usableUrl(og[1])) vod.vod_pic = decodeEntities(absUrl(og[1]));
  if (!vod.vod_pic) {
    var bg = /background-image:\s*url\(\s*['"]?([^'")\s]+)/i.exec(html);
    if (bg && usableUrl(bg[1])) vod.vod_pic = decodeEntities(absUrl(bg[1]));
  }
  if (!vod.vod_pic) {
    var im = /<img[^>]+(?:data-original|data-src|src)=["']([^"']+)["']/i.exec(html);
    if (im && usableUrl(im[1])) vod.vod_pic = decodeEntities(absUrl(im[1]));
  }
  // 简介
  var meta = /<meta[^>]+(?:name|property)=["'](?:description|og:description)["'][^>]+content=["']([^"']{10,600})/i.exec(html);
  if (meta) vod.vod_content = stripTags(meta[1]).slice(0, 500);
  if (!vod.vod_content) {
    var intro = /<div[^>]*class=["'][^"']*\binfo-intro\b[^"']*["'][^>]*>([\s\S]{0,900}?)<\/div>/.exec(html);
    if (intro) vod.vod_content = stripTags(intro[1]).slice(0, 500);
  }
  return vod;
}

/* ============================== 剧集解析 ============================== */

// 线路 + 剧集：#playlistN[data-sid] 分组，.listitem a 为集链接
function parseLines(html) {
  var out = { from: '默认', url: '' };
  if (!html) return out;
  var m;

  // 线路名：<li data-sid="N"><a>天堂云
  var nameById = {};
  var rn = /<li[^>]*data-sid=["'](\d+)["'][^>]*>\s*<a[^>]*>([^<]{1,20})/g;
  while ((m = rn.exec(html)) !== null) {
    var lbl = stripTags(m[2]).trim();
    if (lbl && !nameById[m[1]]) nameById[m[1]] = lbl;
  }

  // 各 tab-pane 的位置与线路号（用于判断某一集归属哪条线路）
  var panes = [];
  var rp = /id=["']playlist\d+["'][^>]*data-sid=["'](\d+)["']/g;
  while ((m = rp.exec(html)) !== null) panes.push({ p: m.index, sid: m[1] });

  // 集链接：<div class="listitem"><a href="...">第01集</a></div>
  var re = /<div[^>]*class=["'][^"']*\blistitem\b[^"']*["'][^>]*>\s*<a[^>]*href=["']([^"']+)["'][^>]*>\s*(?:<[^>]+>\s*)*([^<]{1,25})/g;
  var groups = {}, sids = [], seen = {};
  while ((m = re.exec(html)) !== null) {
    var href = String(m[1] || '').trim();
    if (!href || href.indexOf('javascript:') === 0) continue;
    // 所属线路：位置在当前集之前的最后一个 pane
    var sid = '1';
    for (var i = 0; i < panes.length; i++) {
      if (panes[i].p < m.index) sid = panes[i].sid; else break;
    }
    var key = sid + '_' + href;
    if (seen[key]) continue;
    seen[key] = 1;
    if (!groups[sid]) { groups[sid] = []; sids.push(sid); }
    var label = stripTags(m[2] || '').trim();
    if (!label || !/[\u4e00-\u9fa5A-Za-z0-9]/.test(label)) label = '第' + (groups[sid].length + 1) + '集';
    if (label.length > 20) label = label.slice(0, 20);
    if (/^\d{1,4}$/.test(label)) label = '第' + label + '集';
    groups[sid].push({ name: label, href: absUrl(href) });
  }
  if (!sids.length) return out;

  var from = [], urls = [];
  for (var j = 0; j < sids.length; j++) {
    var sid2 = sids[j];
    var eps = groups[sid2];
    if (!eps.length) continue;
    from.push(nameById[sid2] || ('线路' + (from.length + 1)));
    urls.push(eps.map(function (e) { return e.name + '$' + e.href; }).join('#'));
  }
  if (!urls.length) return out;

  // 线路排序：蓝光 → vip → 其余（站内 line_order 未配置时用默认优先级）
  var keys = ['蓝光', 'vip'];
  var idx = [];
  for (var k = 0; k < urls.length; k++) idx.push(k);
  function pri(name) {
    var t = String(name || '').toLowerCase();
    for (var q = 0; q < keys.length; q++) if (t.indexOf(keys[q].toLowerCase()) >= 0) return q;
    return keys.length;
  }
  idx.sort(function (a, b) { return pri(from[a]) - pri(from[b]) || a - b; });
  var f = [], u = [];
  for (var z = 0; z < idx.length; z++) { f.push(from[idx[z]]); u.push(urls[idx[z]]); }
  out.from = f.join('$$$');
  out.url = u.join('$$$');
  return out;
}

/* ============================== 播放解析 ============================== */

// 播放页取 player_aaaa JSON：平衡括号扫描，兼容单引号与转义斜杠
function parsePlayerJson(html) {
  if (!html) return null;
  var at = html.indexOf(SITE.play_data);
  if (at < 0) return null;
  var start = html.indexOf('{', at);
  if (start < 0) return null;
  var depth = 0, inStr = false, quote = '', esc = false;
  for (var i = start; i < html.length; i++) {
    var c = html.charAt(i);
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === quote) inStr = false;
      continue;
    }
    if (c === '"' || c === "'") { inStr = true; quote = c; }
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) {
        var raw = html.slice(start, i + 1).replace(/\\\//g, '/');
        try { return JSON.parse(raw); } catch (e) {}
        try { return JSON.parse(raw.replace(/'/g, '"').replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/g, '$1"$2":')); } catch (e2) {}
        return null;
      }
    }
  }
  return null;
}

// player_aaaa.url 的三种常见编码（本站恒为 encrypt=0，1/2 保留兼容）
function decodePlayUrl(url, encrypt) {
  var out = String(url == null ? '' : url).replace(/\\\//g, '/');
  var mode = Number(encrypt) || 0;
  if (mode === 1) {
    try { out = decodeURIComponent(out); } catch (e) {}
    if (/%[0-9a-fA-F]{2}/.test(out)) { try { out = decodeURIComponent(out); } catch (e2) {} }
    return out;
  }
  if (mode === 2) {
    try { out = decodeURIComponent(atob(out)); } catch (e3) {}
    return out;
  }
  return out;
}

// 解析落地页二级解析：players/share 页里再找 player_aaaa 或直链 m3u8
async function resolveDeepPlay(url, depth) {
  depth = Number(depth) || 0;
  if (depth >= 2 || !/^https?:\/\//i.test(url)) return '';
  var page = '';
  // 落地页有的 1.5s 可达且含 m3u8，有的（如 vip.dytt-tvs.com）20s 也不通；
  // 超时压到 2.5s：能解就解（parse=0 直连），不能就快速交给 App 嗅探，别让用户干等
  try { page = await getPage(url, PLAY_TTL, 2500); } catch (e) { page = ''; }
  if (!page) return '';
  var data = parsePlayerJson(page);
  if (data && data.url) {
    var real = decodePlayUrl(data.url, data.encrypt);
    if (real && isMediaUrl(real)) return real;
    if (real && depth < 1) return await resolveDeepPlay(real, depth + 1);
  }
  var mm = /["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/i.exec(page);
  return mm ? mm[1] : '';
}

function playResult(url, extra) {
  var out = { parse: 0, url: String(url || '') };
  if (extra && extra.msg) out.msg = extra.msg;
  var low = out.url.toLowerCase();
  if (/\.m3u8(\?|#|$)/.test(low) || /\/m3u8s?(\?|#|$|\/)/.test(low)) out.format = 'application/vnd.apple.mpegurl';
  else if (/\.mp4(\?|#|$)/.test(low) || /\/mp4(\?|#|$|\/)/.test(low)) out.format = 'video/mp4';
  // 播放头只给 User-Agent（带 Referer 会被部分 CDN 判盗链 403）
  out.header = { 'User-Agent': UA };
  if (extra && extra.sniff) out.parse = 1;
  return JSON.stringify(out);
}

/* ============================== 六个路由 ============================== */

function init(cfg) {
  for (var k in pageCache) {
    if (Object.prototype.hasOwnProperty.call(pageCache, k)) delete pageCache[k];
  }
  return VERSION;
}

async function home(filter) {
  var classes = SITE.classes.slice();
  var filters = {};
  for (var i = 0; i < classes.length; i++) filters[classes[i].type_id] = [];
  return JSON.stringify({ class: classes, filters: filters });
}

async function homeVod() {
  try {
    var html = await getPage('/');
    return JSON.stringify({ list: parseVods(html).slice(0, 24) });
  } catch (e) {
    return JSON.stringify({ list: [] });
  }
}

function listUrl(tid, pg) {
  return SITE.urls.list.replace('{tid}', enc(tid)).replace('{pg}', String(pageOf(pg)));
}

async function category(tid, pg, filter, extend) {
  var page = pageOf(pg);
  try {
    var html = await getPage(listUrl(tid, page));
    var items = parseVods(html);
    if (SITE.paging === 'local') {
      var pageCount = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
      var list = page <= pageCount ? items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE) : [];
      return JSON.stringify({ page: page, pagecount: Math.max(pageCount, page), limit: PAGE_SIZE, total: items.length, list: list });
    }
    return JSON.stringify({ page: page, pagecount: 9999, limit: PAGE_SIZE, total: 999999, list: items });
  } catch (e) {
    return JSON.stringify({ page: page, pagecount: 1, limit: PAGE_SIZE, total: 0, list: [] });
  }
}

function detailPath(id) {
  var raw = id;
  if (Array.isArray(raw)) raw = raw.length ? raw[0] : '';
  raw = String(raw == null ? '' : raw).trim();
  if (/^https?:\/\//i.test(raw)) return raw.split('#')[0];
  if (raw.charAt(0) === '/') return raw;
  return SITE.urls.detail.replace('{id}', raw.replace(/^\/+/, ''));
}

async function detail(id) {
  try {
    var html = await getPage(detailPath(id));
    if (!html || html.length < 200) return JSON.stringify({ list: [] });
    var vod = parseDetail(html);
    var lines = parseLines(html);
    // 集数用实际解析出的剧集条数（详情页正文里的「共N集」字段有可能是串页值）
    if (vod.vod_remarks && !/更新到\d+集/.test(vod.vod_remarks)) {
      var firstLine = String(lines.url || '').split('$$$')[0];
      var epCount = firstLine ? firstLine.split('#').length : 0;
      if (epCount > 0) vod.vod_remarks = vod.vod_remarks + ' · 更新到' + epCount + '集';
    }
    var vid = String(id == null ? '' : id).trim();
    if (Array.isArray(vid)) vid = vid.length ? vid[0] : '';
    vod.vod_id = vid.replace(/^\/+/, '');
    if (!vod.vod_name) vod.vod_name = '未知影片';
    vod.vod_play_from = lines.from;          // 必须是 string（App Gson 契约）
    vod.vod_play_url = lines.url;            // 必须是 string
    return JSON.stringify({ list: [vod] });
  } catch (e) {
    return JSON.stringify({ list: [] });
  }
}

async function play(flag, id) {
  try {
    var raw = id;
    if (Array.isArray(raw)) raw = raw.length ? raw[0] : '';
    raw = String(raw == null ? '' : raw).trim();
    if (!raw) return playResult('', { msg: '缺少播放地址' });
    var path = raw;
    if (/^https?:\/\//i.test(path)) {
      // 完整 URL → 只取「路径+查询」，避免重复拼域名
      var um = /^https?:\/\/[^/]+(\/[^?#]*)?(\?[^#]*)?/i.exec(path);
      path = (um && um[1]) ? um[1] : '/';
      if (um && um[2]) path += um[2];
    } else if (path.charAt(0) !== '/') {
      path = '/' + path;
    }
    // 播放页：超时更短、每域只试 1 次，失败立刻交 App 嗅探，别让用户干等
    var html = await getPage(path, PLAY_TTL, PLAY_TIMEOUT);
    if (!html) return playResult('', { msg: '播放页获取失败' });
    var data = parsePlayerJson(html);
    if (data && data.url) {
      var real = decodePlayUrl(data.url, data.encrypt);
      if (real && isMediaUrl(real)) return playResult(real);              // 媒体直链：直接播
      if (real) {
        // 解析落地页（如 /share/<hash>）：再抓一层找真直链，找不到才交 App 嗅探
        var deeper = await resolveDeepPlay(real);
        if (deeper) return playResult(deeper);
        return playResult(real, { sniff: true });
      }
    }
    // 兜底：把播放页交给 App 播放器自行嗅探
    return playResult(activeHost + path, { sniff: true });
  } catch (e) {
    return playResult('', { msg: '播放解析异常' });
  }
}

async function search(wd, quick, pg) {
  var page = pageOf(pg);
  var keyword = String(wd == null ? '' : wd).trim();
  if (!keyword) return JSON.stringify({ page: page, pagecount: 1, limit: PAGE_SIZE, total: 0, list: [] });

  // 本站 /search 页面只渲染「热门搜索」，真实结果必须走这个 AJAX JSON 接口
  try {
    // 搜索接口同样走双域名竞速（JSON 含 '{'，不会被误判成二进制）
    var json = await fetchPage(SITE.urls.search_suggest.replace('{kw}', enc(keyword)).replace('{pg}', String(page)), TIMEOUT);
    if (json) {
      var data = null;
      try { data = JSON.parse(json); } catch (e) { data = null; }
      var arr = (data && data.list) || [];
      var out = [];
      for (var i = 0; i < arr.length; i++) {
        var it = arr[i] || {};
        var slug = String(it.en || it.url_name || '').replace(/^\/+/, '');
        if (!slug || !it.name) continue;
        var pic = String(it.pic || '');
        if (pic) pic = decodeEntities(absUrl(pic));
        // movie/ 与 tv/ 前缀在本站等价（实测集数/线路一致），统一用 tv/ 直达详情
        out.push({ vod_id: 'tv/' + slug, vod_name: cleanTitle(it.name), vod_pic: pic, vod_remarks: '' });
      }
      if (out.length) {
        return JSON.stringify({
          page: page, pagecount: Math.max(1, Number(data.pagecount || 1)),
          limit: PAGE_SIZE, total: Number(data.total || out.length), list: out
        });
      }
    }
  } catch (e) {}

  // 兜底：首页 + 各分类页本地索引
  var pages = [], tasks = [];
  try { pages.push(await getPage('/')); } catch (e) {}
  for (var c = 0; c < SITE.classes.length; c++) tasks.push(getPage(listUrl(SITE.classes[c].type_id, 1)));
  try { pages = pages.concat(await Promise.all(tasks)); } catch (e) {}
  var items = [], seen = {};
  for (var p = 0; p < pages.length; p++) {
    var vs = parseVods(pages[p]);
    for (var v = 0; v < vs.length; v++) if (!seen[vs[v].vod_id]) { seen[vs[v].vod_id] = 1; items.push(vs[v]); }
  }
  var needle = keyword.replace(/\s+/g, '').toLowerCase();
  items = items.filter(function (it) {
    return String(it.vod_name || '').replace(/\s+/g, '').toLowerCase().indexOf(needle) >= 0;
  });
  var pageCount = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  var list = page <= pageCount ? items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE) : [];
  return JSON.stringify({ page: page, pagecount: pageCount, limit: PAGE_SIZE, total: items.length, list: list });
}

/* --------------------------------- 导出 --------------------------------- */

export function __jsEvalReturn() {
  return { init, home, homeVod, category, detail, play, search };
}
