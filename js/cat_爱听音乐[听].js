/* ========================== 编码/Base64 工具 ========================== */

function utf8Bytes(str) {
  const src = String(str == null ? '' : str);
  const out = [];
  for (let i = 0; i < src.length; i++) {
    let cp = src.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < src.length) {
      const lo = src.charCodeAt(i + 1);
      if (lo >= 0xdc00 && lo <= 0xdfff) { cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00); i += 1; }
    }
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
  }
  return out;
}

function bytesToUtf8(bytes) {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i++];
    let cp;
    if (b < 0x80) cp = b;
    else if (b >= 0xc0 && b < 0xe0) { cp = ((b & 0x1f) << 6) | (bytes[i++] & 0x3f); }
    else if (b >= 0xe0 && b < 0xf0) { cp = ((b & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f); }
    else { cp = ((b & 0x07) << 18) | ((bytes[i++] & 0x3f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f); }
    if (cp > 0xffff) {
      cp -= 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    } else out += String.fromCharCode(cp);
  }
  return out;
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function b64Encode(text) {
  const bytes = utf8Bytes(text);
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : -1;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : -1;
    out += B64_CHARS.charAt(b0 >> 2);
    out += B64_CHARS.charAt(((b0 & 3) << 4) | (b1 < 0 ? 0 : b1 >> 4));
    out += b1 < 0 ? '=' : B64_CHARS.charAt(((b1 & 15) << 2) | (b2 < 0 ? 0 : b2 >> 6));
    out += b2 < 0 ? '=' : B64_CHARS.charAt(b2 & 63);
  }
  return out;
}

function b64Decode(text) {
  const s = String(text == null ? '' : text).replace(/[^A-Za-z0-9+/=]/g, '');
  const bytes = [];
  let i = 0;
  while (i < s.length) {
    const c1 = B64_CHARS.indexOf(s.charAt(i++));
    const c2 = B64_CHARS.indexOf(s.charAt(i++));
    const c3 = B64_CHARS.indexOf(s.charAt(i++));
    const c4 = B64_CHARS.indexOf(s.charAt(i++));
    if (c1 < 0 || c2 < 0) break;
    bytes.push(((c1 & 63) << 2) | ((c2 & 48) >> 4));
    if (c3 >= 0 && s.charAt(i - 2) !== '=') bytes.push(((c2 & 15) << 4) | ((c3 & 60) >> 2));
    if (c4 >= 0 && s.charAt(i - 1) !== '=') bytes.push(((c3 & 3) << 6) | (c4 & 63));
  }
  return bytesToUtf8(bytes);
}
/*
 * 猫源（App 端 cat 源 / QuickJS 契约）——由 /home/spider/py/爱听音乐[听].py 转换
 * 站点：爱玩音乐网 https://www.22a5.com
 * 类型：音乐 / 音频（[听]，MP3 直链 + LRC 歌词）
 *
 * 契约要点：
 *  1) 六个路由全部返回 JSON 字符串，不是对象。
 *  2) 无 Web API / 无 cheerio：HTML 全部用纯 JS 正则 + 手写容器切片解析。
 *  3) ★ 站点有「安全人机验证」：抓到 csrf_token 后 POST {csrf_token, human_check:'on'} 放行；
 *     且 App 的 req 不带 CookieJar，所以要自己保存/回送 Set-Cookie（PHPSESSID 等）。
 *  4) play 返回 format:'audio/mpeg'，歌词走 Result.lrc，封面走 Result.artwork。
 *  5) 播放头只给 User-Agent（仅当地址仍是 22a5.com 时才补 Referer）。
 */

const HOST = 'https://www.22a5.com';
const UA = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const TIMEOUT = 12000;

const CLASSES = [
  { type_id: '/singerlist/index/index/index/index.html', type_name: '歌手' },
  { type_id: '/list/top.html', type_name: 'TOP榜单' },
  { type_id: '/list/new.html', type_name: '新歌榜' },
  { type_id: '/radiolist/index.html', type_name: '电台' },
  { type_id: '/mvlist/oumei.html', type_name: '高清MV' },
  { type_id: '/albumlist/index.html', type_name: '专辑' },
  { type_id: '/playtype/index.html', type_name: '歌单' },
];

const LIST_CONTAINERS = ['play_list', 'video_list', 'pic_list', 'singer_list', 'base_l', 'ali', 'layui-row'];
const FILTER_CONTAINERS = ['ilingku_fl', 'class_list', 'screen_list', 'box_list', 'nav_list'];
const SONG_RE = /\/(song|mp3|radio|radiolist|radioplay)\/([^/]+)\.html/;
const VIDEO_RE = /\/(video|mp4)\/([^/]+)\.html/;

let COOKIE = '';
let FILTER_CACHE = null;

/* ========================== 基础工具 ========================== */

function str(v) { return v === null || v === undefined ? '' : String(v); }
function num(v, fb) { const n = Number(v); return Number.isFinite(n) ? n : (fb || 0); }
function pageOf(v) { const n = num(v, 1); return n > 0 ? n : 1; }

function abs(u) {
  const s = str(u).trim();
  if (!s) return '';
  if (s.indexOf('http') === 0) return s;
  if (s.indexOf('//') === 0) return 'https:' + s;
  return HOST + (s.charAt(0) === '/' ? '' : '/') + s;
}

function stripTags(s) { return str(s).replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&/g, '&').replace(/\s+/g, ' ').trim(); }

function cleanText(s) {
  return stripTags(s)
    .replace(/(爱玩音乐网|视频下载说明|视频下载地址|www\.2t58\.com|MP3免费下载|LRC歌词下载|全部歌曲|\[第\d+页\]|刷新|每日推荐|最新|热门|推荐|MV|高清|无损)/gi, '')
    .trim();
}

function headerValue(headers, name) {
  if (!headers) return '';
  const lower = name.toLowerCase();
  const keys = Object.keys(headers);
  for (let i = 0; i < keys.length; i++) {
    if (keys[i].toLowerCase() === lower) {
      const v = headers[keys[i]];
      if (Array.isArray(v)) return v.length ? str(v[0]) : '';
      return str(v);
    }
  }
  return '';
}

function saveCookies(resp) {
  if (!resp || !resp.headers) return;
  let raw = '';
  const keys = Object.keys(resp.headers);
  for (let i = 0; i < keys.length; i++) {
    if (keys[i].toLowerCase() !== 'set-cookie') continue;
    const v = resp.headers[keys[i]];
    if (Array.isArray(v)) raw += v.join(',');
    else raw += str(v);
  }
  if (!raw) return;
  const list = raw.split(/,(?=[^;]+=)/);
  for (let i = 0; i < list.length; i++) {
    const first = str(list[i]).split(';')[0].trim();
    if (!first || first.indexOf('=') < 0) continue;
    const name = first.split('=')[0];
    const keep = [];
    const olds = COOKIE.split(';');
    for (let j = 0; j < olds.length; j++) {
      const t = olds[j].trim();
      if (t && t.split('=')[0] !== name) keep.push(t);
    }
    keep.push(first);
    COOKIE = keep.join('; ');
  }
}

function baseHeaders() {
  const h = {
    'User-Agent': UA,
    'Accept-Language': 'zh-CN,zh;q=0.9',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  };
  if (COOKIE) h.Cookie = COOKIE;
  return h;
}

/* ========================== 网络层（带人机验证绕过） ========================== */

async function rawReq(url, options) {
  try {
    const resp = await req(url, options);
    if (resp) saveCookies(resp);
    return resp;
  } catch (e) {
    return null;
  }
}

// 抓页面：遇到「安全人机验证」就自动 csrf_token + human_check=on 放行
async function fetchPage(url) {
  const full = abs(url);
  const resp = await rawReq(full, { method: 'GET', headers: baseHeaders(), timeout: TIMEOUT });
  let text = resp && typeof resp.content === 'string' ? resp.content : '';
  if (!text) return '';
  if (text.indexOf('安全人机验证') < 0 && text.indexOf('human_check') < 0) return text;
  const m = text.match(/name="csrf_token"\s+value="([^"]+)"/);
  if (!m) return text;
  const headers = baseHeaders();
  headers['Content-Type'] = 'application/x-www-form-urlencoded';
  headers['X-Requested-With'] = 'XMLHttpRequest';
  const post = await rawReq(full, {
    method: 'post',
    headers: headers,
    data: { csrf_token: m[1], human_check: 'on' },
    postType: 'form',
    timeout: TIMEOUT,
  });
  if (post && typeof post.content === 'string' && post.content.length) return post.content;
  return '';
}

async function apiCall(path, params, method, data, headers, noRedirect) {
  let qs = '';
  if (params) {
    const keys = Object.keys(params);
    for (let i = 0; i < keys.length; i++) {
      qs += (i ? '&' : '') + encodeURIComponent(keys[i]) + '=' + encodeURIComponent(str(params[keys[i]]));
    }
  }
  const url = HOST + path + (qs ? '?' + qs : '');
  const h = baseHeaders();
  if (headers) for (const k in headers) { if (Object.prototype.hasOwnProperty.call(headers, k)) h[k] = headers[k]; }
  const options = { method: method || 'get', headers: h, timeout: TIMEOUT };
  if (noRedirect) options.redirect = 0;
  if (method === 'post') { options.data = data || {}; options.postType = 'form'; }
  const resp = await rawReq(url, options);
  if (!resp) return '';
  const loc = headerValue(resp.headers, 'location');
  if (loc) return abs(loc.trim());
  const body = str(resp.content).trim();
  if (body) {
    try {
      const j = JSON.parse(body);
      if (j && j.url) return abs(str(j.url).replace(/\\\//g, '/'));
    } catch (e) {}
    if (body.indexOf('http') === 0) return body;
  }
  return '';
}

/* ========================== HTML 解析 ========================== */

// 按 class 找容器并返回其内部 HTML（按 div/ul/section/main 深度配平）
function sliceContainer(html, cls) {
  const re = new RegExp('<(div|ul|section|main)[^>]*class="[^"]*\\b' + cls + '\\b[^"]*"[^>]*>', 'i');
  const m = re.exec(html);
  if (!m) return '';
  const start = m.index;
  const tagRe = /<(\/?)(div|ul|section|main)\b[^>]*>/gi;
  tagRe.lastIndex = start;
  let depth = 0;
  let t;
  while ((t = tagRe.exec(html)) !== null) {
    if (t[1] === '/') {
      depth--;
      if (depth === 0) return html.slice(start, tagRe.lastIndex);
    } else {
      depth++;
    }
  }
  return html.slice(start);
}

function collectLis(html, classes) {
  const out = [];
  for (let i = 0; i < classes.length; i++) {
    const seg = sliceContainer(html, classes[i]);
    if (!seg) continue;
    const re = /<li\b[^>]*>[\s\S]*?<\/li>/gi;
    let m;
    while ((m = re.exec(seg)) !== null) out.push(m[0]);
    if (out.length) break;
  }
  return out;
}

function firstAnchor(li) {
  const m = li.match(/<a\b([^>]*)>([\s\S]*?)<\/a>/i);
  if (!m) return null;
  const attrs = m[1];
  const href = (attrs.match(/href\s*=\s*"([^"]*)"/i) || attrs.match(/href\s*=\s*'([^']*)'/i) || [])[1] || '';
  const title = (attrs.match(/title\s*=\s*"([^"]*)"/i) || [])[1] || '';
  return { href: href, title: title, text: stripTags(m[2]) };
}

function nameOfLi(li) {
  const m = li.match(/<div[^>]*class="[^"]*\bname\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
  if (m) {
    const t = stripTags(m[1]);
    if (t) return t;
  }
  return '';
}

function picOfLi(li) {
  const re = /<img\b[^>]*src\s*=\s*"([^"]*)"/i;
  let m = li.match(re);
  if (!m) {
    const picSeg = sliceContainer(li, 'pic');
    if (picSeg) m = picSeg.match(re);
  }
  if (!m) return '';
  let src = str(m[1]).trim();
  if (!src) return '';
  if (src.indexOf('//') === 0) return 'https:' + src;
  return abs(src);
}

function parseList(html, tid) {
  const out = [];
  const items = collectLis(html, LIST_CONTAINERS);
  const seen = {};
  for (let i = 0; i < items.length; i++) {
    const li = items[i];
    const a = firstAnchor(li);
    if (!a) continue;
    const href = str(a.href).trim();
    if (!href || href === '/') continue;
    if (href.indexOf('/user/') === 0 || href.indexOf('/login/') === 0 || href.indexOf('javascript') === 0) continue;
    const name = cleanText(nameOfLi(li) || a.title || a.text);
    if (!name) continue;
    const key = href + '|' + name;
    if (seen[key]) continue;
    seen[key] = 1;
    const isSinger = href.indexOf('/singer/') >= 0 || str(tid).indexOf('/singerlist') >= 0;
    let type = 'rect';
    let ratio = 1.33;
    if (isSinger) { type = 'oval'; ratio = 1; }
    else if (str(tid).indexOf('/list/') >= 0 || str(tid).indexOf('/playtype/') >= 0 || str(tid).indexOf('/albumlist/') >= 0) { type = 'list'; ratio = 1.33; }
    out.push({
      vod_id: abs(href),
      vod_name: name,
      vod_pic: picOfLi(li),
      style: { type: type, ratio: ratio },
    });
  }
  return out;
}

function fetchFilters(html, url) {
  const filters = [];
  for (let i = 0; i < FILTER_CONTAINERS.length; i++) {
    const cls = FILTER_CONTAINERS[i];
    const seg = sliceContainer(html, cls);
    if (!seg) continue;
    const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let m;
    const opts = [{ n: '全部', v: url.indexOf('top') >= 0 ? 'top' : 'index' }];
    const seen = {};
    while ((m = re.exec(seg)) !== null) {
      const href = (m[1].match(/href\s*=\s*"([^"]*)"/i) || [])[1] || '';
      if (!href) continue;
      let v = str(href).split('?')[0].replace(/\/+$/, '').split('/').pop().replace(/\.html$/i, '');
      if (!v || seen[v]) continue;
      seen[v] = 1;
      opts.push({ n: stripTags(m[2]), v: v });
    }
    if (opts.length > 1) filters.push({ key: i ? 'id' + i : 'id', name: '分类', value: opts });
  }
  return filters;
}

const RADIO_FILTER = [{
  key: 'id', name: '分类', value: [
    { n: '最新', v: 'index' }, { n: '最热', v: 'hot' }, { n: '有声小说', v: 'novel' },
    { n: '相声', v: 'xiangyi' }, { n: '音乐', v: 'music' }, { n: '情感', v: 'emotion' },
    { n: '国漫', v: 'game' }, { n: '影视', v: 'yingshi' }, { n: '脱口秀', v: 'talkshow' },
    { n: '历史', v: 'history' }, { n: '儿童', v: 'children' }, { n: '教育', v: 'education' },
    { n: '八卦', v: 'gossip' }, { n: '推理', v: 'tuili' }, { n: '头条', v: 'headline' },
  ],
}];

const SINGER_FILTER = [
  { key: 'area', name: '地区', value: [
    { n: '全部', v: 'index' }, { n: '华语', v: 'huayu' }, { n: '欧美', v: 'oumei' },
    { n: '韩国', v: 'hanguo' }, { n: '日本', v: 'ribrn' },
  ] },
  { key: 'sex', name: '性别', value: [
    { n: '全部', v: 'index' }, { n: '男', v: 'male' }, { n: '女', v: 'girl' }, { n: '组合', v: 'band' },
  ] },
  { key: 'genre', name: '流派', value: [
    { n: '全部', v: 'index' }, { n: '流行', v: 'liuxing' }, { n: '电子', v: 'dianzi' },
    { n: '摇滚', v: 'yaogun' }, { n: '嘻哈', v: 'xiha' }, { n: 'R&B', v: 'rb' },
    { n: '民谣', v: 'minyao' }, { n: '爵士', v: 'jueshi' }, { n: '古典', v: 'gudian' },
  ] },
];

function lrcUrlOf(mid) { return HOST + '/plug/down.php?ac=music&lk=lrc&id=' + encodeURIComponent(mid); }

function packPlay(url, lrc) {
  return b64Encode('0@@@@' + url + (lrc ? '|||' + lrc : ''));
}

function filterLrcAds(text) {
  const lines = str(text).split(/\r?\n/);
  const out = [];
  const adPatterns = [
    /欢迎来访.*/, /本站.*/, /.*广告.*/, /QQ群.*/, /.*www\..*/i, /.*http.*/i,
    /.*\.com.*/i, /.*\.cn.*/i, /.*\.net.*/i, /.*音乐网.*/, /.*提供.*/, /.*下载.*/,
  ];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\[\d{2}:\d{2}/.test(line)) {
      let isAd = false;
      for (let j = 0; j < adPatterns.length; j++) {
        if (adPatterns[j].test(line)) { isAd = true; break; }
      }
      if (!isAd) out.push(line);
    } else out.push(line);
  }
  return out.join('\n');
}

/* ========================== 六个路由 ========================== */

function init(cfg) { return true; }

async function home(filter) {
  const filters = {};
  if (FILTER_CACHE) {
    for (const k in FILTER_CACHE) { if (Object.prototype.hasOwnProperty.call(FILTER_CACHE, k)) filters[k] = FILTER_CACHE[k]; }
  } else {
    const cache = {};
    for (let i = 0; i < CLASSES.length; i++) {
      const c = CLASSES[i];
      if (c.type_id.indexOf('singerlist') >= 0) continue;
      const html = await fetchPage(c.type_id);
      if (!html) continue;
      const f = fetchFilters(html, c.type_id);
      if (f.length) { filters[c.type_id] = f; cache[c.type_id] = f; }
    }
    FILTER_CACHE = cache;
  }
  filters['/radiolist/index.html'] = RADIO_FILTER;
  filters['/singerlist/index/index/index/index.html'] = SINGER_FILTER;
  return JSON.stringify({ class: CLASSES, filters: filters });
}

function homeVod() { return JSON.stringify({ list: [] }); }

async function category(tid, pg, filter, extend) {
  const page = pageOf(pg);
  let url = str(tid);
  const ex = (extend && typeof extend === 'object') ? extend : {};
  if (url.indexOf('/singerlist/') >= 0) {
    const parts = url.split('/');
    if (parts.length >= 6) {
      const segs = [];
      const keys = ['area', 'sex', 'genre'];
      for (let i = 0; i < keys.length; i++) {
        const v = str(ex[keys[i]]);
        segs.push(v || parts[i + 2]);
      }
      const ch = str(ex.char) || 'index';
      url = '/' + parts[1] + '/' + segs[0] + '/' + segs[1] + '/' + segs[2] + '/' + ch + '.html';
    }
  } else if (ex.id && str(ex.id) !== 'index' && str(ex.id) !== 'top') {
    const v = str(ex.id);
    if (url.indexOf('index.html') >= 0) url = url.replace('index.html', v + '.html');
    else if (url.indexOf('top.html') >= 0) url = url.replace('top.html', v + '.html');
    else url = url.replace(/[^/]+$/, v + '.html');
  }
  if (page > 1) {
    const sep = (url.indexOf('/singerlist/') >= 0 || url.indexOf('/radiolist/') >= 0 || url.indexOf('/mvlist/') >= 0 || url.indexOf('/playtype/') >= 0 || url.indexOf('/list/') >= 0) ? '/' : '_';
    url = url.replace(/(_?\d+)?\.html$/, sep + page + '.html');
  }
  const html = await fetchPage(url);
  if (!html) {
    return JSON.stringify({ list: [{ vod_id: 'diag', vod_name: '加载失败', vod_pic: '', vod_content: '请求失败：' + url, style: { type: 'rect', ratio: 1.33 } }], page: page, pagecount: 1, limit: 90, total: 1 });
  }
  const list = parseList(html, str(tid));
  if (!list.length && page === 1) {
    return JSON.stringify({ list: [{ vod_id: 'diag', vod_name: '解析不到列表', vod_pic: '', vod_content: '可能站点改版或触发了人机验证：' + url, style: { type: 'rect', ratio: 1.33 } }], page: page, pagecount: 1, limit: 90, total: 1 });
  }
  return JSON.stringify({ list: list, page: page, pagecount: 9999, limit: 90, total: 999999 });
}

async function search(wd, quick, pg) {
  const page = pageOf(pg);
  const keyword = str(wd).trim();
  if (!keyword) return JSON.stringify({ list: [], page: page, pagecount: 1, limit: 90, total: 0 });
  const html = await fetchPage('/so/' + encodeURIComponent(keyword) + '/' + page + '.html');
  const list = html ? parseList(html, 'search') : [];
  return JSON.stringify({ list: list, page: page, pagecount: 9999, limit: 90, total: 999999 });
}

async function detail(id) {
  let raw = id;
  if (Array.isArray(raw)) raw = raw.length ? raw[0] : '';
  raw = str(raw).trim();
  if (!raw) return JSON.stringify({ list: [] });
  const url = abs(raw);
  const html = await fetchPage(url);
  if (!html) {
    return JSON.stringify({ list: [{ vod_id: url, vod_name: '获取详情失败', vod_pic: '', vod_content: '请求失败：' + url, vod_play_from: '', vod_play_url: '' }] });
  }
  const h1 = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  let name = h1 ? cleanText(h1[1]) : '';
  if (!name) {
    const ti = html.match(/<title>([\s\S]*?)<\/title>/i);
    if (ti) name = cleanText(ti[1]);
  }
  let pic = '';
  const imgRe = /<img\b[^>]*src\s*=\s*"([^"]*)"/i;
  for (let i = 0; i < ['djpg', 'pic', 'djpic'].length; i++) {
    const seg = sliceContainer(html, ['djpg', 'pic', 'djpic'][i]);
    if (!seg) continue;
    const m = seg.match(imgRe);
    if (m) { pic = abs(m[1]); break; }
  }

  const vod = { vod_id: url, vod_name: name || '未知', vod_pic: pic, vod_content: '', vod_play_from: '爱听音乐', vod_play_url: '' };

  // 歌单/专辑/榜单/歌手/电台页：抓歌单里的歌曲
  const isPlaylist = /(\/playlist\/|\/album\/|\/list\/|\/singer\/|\/special\/|\/radio\/|\/radiolist\/)/.test(url);
  if (isPlaylist) {
    const eps = [];
    const first = collectEps(html);
    for (let i = 0; i < first.length; i++) eps.push(first[i]);
    // 追加分页里的歌（最多再抓 6 页，App 里 req 是同步阻塞，不能无限抓）
    const pages = [];
    const pre = /<a\b[^>]*href\s*=\s*"([^"]*(?:_|\/)\d+\.html)"[^>]*>/gi;
    let m;
    while ((m = pre.exec(html)) !== null) {
      const u = abs(m[1]);
      if (u && u !== url && pages.indexOf(u) < 0) pages.push(u);
    }
    const limit = Math.min(pages.length, 6);
    for (let i = 0; i < limit; i++) {
      const sub = await fetchPage(pages[i]);
      if (!sub) continue;
      const more = collectEps(sub);
      for (let j = 0; j < more.length; j++) eps.push(more[j]);
    }
    if (eps.length) {
      vod.vod_play_from = '播放列表';
      vod.vod_play_url = eps.join('#');
      return JSON.stringify({ list: [vod] });
    }
  }

  const playList = [];
  const mid = url.match(SONG_RE);
  if (mid) {
    playList.push('播放$' + packPlay(url, lrcUrlOf(mid[2])));
  } else {
    const vid = url.match(VIDEO_RE);
    if (vid) {
      const qs = [['蓝光', 1080], ['超清', 720], ['高清', 480]];
      for (let i = 0; i < qs.length; i++) {
        const u = await apiCall('/plug/down.php', { ac: 'vplay', id: vid[2], q: qs[i][1] }, 'get', null, null, true);
        if (u) playList.push(qs[i][0] + '$' + packPlay(u));
      }
    }
  }
  vod.vod_play_url = playList.length ? playList.join('#') : '解析失败$' + packPlay('1@@@@' + url);
  return JSON.stringify({ list: [vod] });
}

function collectEps(html) {
  const eps = [];
  const items = collectLis(html, ['play_list', 'song_list', 'music_list']);
  for (let i = 0; i < items.length; i++) {
    const li = items[i];
    const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(li)) !== null) {
      const href = (m[1].match(/href\s*=\s*"([^"]*)"/i) || [])[1] || '';
      const mid = href.match(SONG_RE);
      if (!mid) continue;
      const full = abs(href);
      const title = cleanText(stripTags(m[2]) || nameOfLi(li));
      eps.push((title || '播放') + '$' + packPlay(full, lrcUrlOf(mid[2])));
      break;
    }
  }
  return eps;
}

async function play(flag, id) {
  let raw = id;
  if (Array.isArray(raw)) raw = raw.length ? raw[0] : '';
  raw = str(raw).trim();
  const head = { 'User-Agent': UA };
  if (!raw) return JSON.stringify({ parse: 0, url: '', header: head, msg: '缺少播放参数' });
  const decoded = b64Decode(raw);
  const tail = decoded.split('@@@@').pop();
  const parts = tail.split('|||');
  let url = parts[0].replace(/\\\//g, '/');
  const lrcUrl = parts.length > 1 ? parts[1] : '';

  if (url.indexOf('.html') >= 0 && !/\.(m3u8|mp4|mp3|m4a|flv)(\?|$)/i.test(url)) {
    const mid = url.match(SONG_RE);
    if (mid) {
      let r = await apiCall('/js/play.php', null, 'post', { id: mid[2], type: 'music' }, {
        Referer: url.replace('http://', 'https://'),
        'X-Requested-With': 'XMLHttpRequest',
      });
      if (!r || r.indexOf('.php') >= 0) {
        // 兜底 1：GET 版 play.php
        r = await apiCall('/js/play.php', { id: mid[2], type: 'music' }, 'get', null, {
          Referer: url.replace('http://', 'https://'),
          'X-Requested-With': 'XMLHttpRequest',
        });
      }
      if (!r || r.indexOf('.php') >= 0) {
        // 兜底 2：回到歌曲页里直接抓媒体直链
        const html = await fetchPage(url);
        if (html) {
          const m = html.match(/https?:\\?\/\\?\/[^"'\s<>]+\.(mp3|m4a|flac)(\?[^"'\s<>]*)?/i);
          if (m) r = m[0].replace(/\\\//g, '/');
        }
      }
      if (r && r.indexOf('.php') < 0) url = r;
    } else {
      const vid = url.match(VIDEO_RE);
      if (vid) {
        const qs = [1080, 720, 480];
        for (let i = 0; i < qs.length; i++) {
          const u = await apiCall('/plug/down.php', { ac: 'vplay', id: vid[2], q: qs[i] }, 'get', null, null, true);
          if (u) { url = u; break; }
        }
      }
    }
  }

  if (url.indexOf('22a5.com') >= 0) head.Referer = HOST + '/';
  const out = { parse: 0, url: url, header: head, format: 'audio/mpeg' };
  if (!url) out.msg = '解析失败，请换源';
  if (lrcUrl) {
    try {
      const resp = await rawReq(lrcUrl, { method: 'GET', headers: { 'User-Agent': UA, Referer: HOST + '/' }, timeout: 8000 });
      if (resp && resp.content) out.lrc = filterLrcAds(resp.content);
    } catch (e) {}
  }
  return JSON.stringify(out);
}

/* --------------------------------- 导出 --------------------------------- */

export function __jsEvalReturn() {
  return { init, home, homeVod, category, detail, play, search };
}
