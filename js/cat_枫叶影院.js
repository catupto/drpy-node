/*
 * 枫叶影院（maihaolian 系）App 端 cat 源
 * 版本：v2.0
 *
 * 站点入口：
 *   https://maihaolian.com
 *   https://www.maihaolian.com
 *   https://www.cadkssb.com
 *   https://www.zzztool.com
 *
 * 说明：
 *   1. 首访存在 pddf_t JS 挑战，httpGet 自动取 token 并带 Cookie 重放。
 *   2. 分类、推荐走 /ajax/data JSON 接口。
 *   3. 三个站点的模板不同，详情同时兼容 anthology-* 与 mx-anthology-*。
 *   4. 不同站点不是同一数据库，vod_id 带 host 标记，防止列表/详情串号。
 *   5. 搜索页被图形验证码拦截，使用分类 JSON 建立本地搜索索引。
 *   6. 播放短码服务端换流，并真校验 m3u8/mp4；失败后换同集其它线路。
 */

const VERSION = '2.0';
const SITE_NAME = '枫叶影院';
const UA =
  'Mozilla/5.0 (Linux; Android 13; SM-S9080) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const TIMEOUT = 15000;
const MIME_HLS = 'application/vnd.apple.mpegurl';
const PAGE_TTL = 300000;
const JSON_TTL = 180000;
const CONFIG_TTL = 3600000;
const SEARCH_TTL = 600000;
const SEARCH_PAGES_PER_CLASS = 3;

const HOST_DEFS = [
  { key: 'm', url: 'https://maihaolian.com', group: 'm' },
  { key: 'w', url: 'https://www.maihaolian.com', group: 'm' },
  { key: 'z', url: 'https://www.zzztool.com', group: 'z' },
  { key: 'c', url: 'https://www.cadkssb.com', group: 'c' },
];

const CLASSES = [
  { type_id: '1', type_name: '电影' },
  { type_id: '2', type_name: '电视剧' },
  { type_id: '3', type_name: '综艺' },
  { type_id: '4', type_name: '动漫' },
  { type_id: '5', type_name: '短剧' },
];

const PARSE_API_2K = 'https://zzrs.mfdyvip.com/player/?url=';
const PARSE_API_4K = 'https://fgsrg.hzqingshan.com/player/?url=';
const LEGACY_PARSE_REFERER = 'https://www.ht10010.com/';
const PLAY_PARSE_MAP = {
  co: PARSE_API_2K,
  qsvip: PARSE_API_2K,
  BBA: PARSE_API_2K,
  vwnet: PARSE_API_2K,
  YYNB: PARSE_API_2K,
  qiyi: PARSE_API_2K,
  bilibili: PARSE_API_2K,
  qq: PARSE_API_2K,
  youku: PARSE_API_2K,
  JD4K: PARSE_API_4K,
  JD2K: PARSE_API_4K,
};

let activeKey = 'm';
const pageCache = {};
const jsonCache = {};
const cookieJars = {};
const playerConfigCache = {};
let searchIndexCache = { time: 0, hostKey: '', items: [] };

/* --------------------------- 纯 JS URL 工具 --------------------------- */

function splitUrl(raw) {
  const s = String(raw == null ? '' : raw).trim();
  const m = s.match(/^([A-Za-z][A-Za-z0-9+.\-]*):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/);
  if (m) {
    return {
      scheme: m[1], host: m[2], path: m[3] || '',
      query: m[4] || '', hash: m[5] || '',
    };
  }
  const p = s.match(/^\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/);
  if (p) {
    return {
      scheme: '', host: p[1], path: p[2] || '',
      query: p[3] || '', hash: p[4] || '',
    };
  }
  const r = s.match(/^([^?#]*)(\?[^#]*)?(#.*)?$/);
  return {
    scheme: '', host: '', path: r[1] || '',
    query: r[2] || '', hash: r[3] || '',
  };
}

function normalizePath(path) {
  const p = String(path || '');
  const absolute = p.charAt(0) === '/';
  const trailing = p.length > 1 && p.charAt(p.length - 1) === '/';
  const out = [];
  const parts = p.split('/');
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
  return res || (absolute ? '/' : '');
}

function resolveUrl(base, rel) {
  const s = String(rel == null ? '' : rel).trim();
  if (!s) return String(base || '');
  if (/^data:/i.test(s)) return '';
  const r = splitUrl(s);
  if (r.scheme) return s;
  const b = splitUrl(base);
  const scheme = b.scheme || 'https';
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
  if (!u.host) return activeHostUrl() + '/';
  return (u.scheme || 'https') + '://' + u.host + '/';
}

function pathWithQuery(url) {
  const u = splitUrl(url);
  if (!u.host) return String(url || '');
  return u.path + (u.query || '');
}

function addQuery(url, key, value) {
  const s = String(url || '');
  if (!s) return s;
  const hashAt = s.indexOf('#');
  const hash = hashAt >= 0 ? s.slice(hashAt) : '';
  let base = hashAt >= 0 ? s.slice(0, hashAt) : s;
  base += (base.indexOf('?') >= 0 ? '&' : '?') + key + '=' + encodeURIComponent(String(value == null ? '' : value));
  return base + hash;
}

function encodeParams(obj) {
  const parts = [];
  for (const key in obj) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
    const value = obj[key];
    if (value === '' || value === null || value === undefined) continue;
    parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(value)));
  }
  return parts.join('&');
}

/* ------------------------------ 基础工具 ------------------------------ */

function decodeEntities(text) {
  const named = {
    amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ',
  };
  return String(text == null ? '' : text).replace(
    /&([a-z]+|#\d+|#x[0-9a-f]+);/gi,
    function (all, entity) {
      const key = String(entity).toLowerCase();
      if (Object.prototype.hasOwnProperty.call(named, key)) return named[key];
      if (key.charAt(0) === '#') {
        const hex = key.charAt(1) === 'x';
        const num = Number.parseInt(key.slice(hex ? 2 : 1), hex ? 16 : 10);
        if (Number.isFinite(num)) {
          try { return String.fromCharCode(num); } catch (e) { return all; }
        }
      }
      return all;
    }
  );
}

function stripTags(html) {
  return decodeEntities(
    String(html == null ? '' : html)
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<[^>]+>/g, '')
  ).replace(/\s+/g, ' ').trim();
}

function pageOf(value) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

function filterValue(value) {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return '';
  if (typeof value === 'object') {
    if (value.v !== undefined && value.v !== null) return String(value.v);
    if (value.w !== undefined && value.w !== null) return String(value.w);
    if (value.value !== undefined && value.value !== null) return String(value.value);
    return '';
  }
  return String(value);
}

function markVersion(list) {
  if (!Array.isArray(list) || !list.length) return;
  const marker = 'v' + VERSION;
  const first = list[0];
  const remark = String(first.vod_remarks || '');
  if (remark.indexOf(marker) < 0) first.vod_remarks = (remark + ' ' + marker).trim();
}

function diagnosticVod(message) {
  return {
    vod_id: 'fengye_diagnostic',
    vod_name: SITE_NAME + ' v' + VERSION + ' · 接口诊断',
    vod_pic: '',
    vod_remarks: '请稍后重试',
    vod_content: String(message || '未知错误'),
  };
}

/* ------------------------------ 域名管理 ------------------------------ */

function hostDef(key) {
  for (let i = 0; i < HOST_DEFS.length; i++) {
    if (HOST_DEFS[i].key === key) return HOST_DEFS[i];
  }
  return HOST_DEFS[0];
}

function activeHostUrl() {
  return hostDef(activeKey).url;
}

function keyForHostUrl(url) {
  const host = splitUrl(url).host.toLowerCase();
  for (let i = 0; i < HOST_DEFS.length; i++) {
    const h = splitUrl(HOST_DEFS[i].url).host.toLowerCase();
    if (host === h) return HOST_DEFS[i].key;
  }
  return '';
}

function uniquePush(arr, value) {
  if (value && arr.indexOf(value) < 0) arr.push(value);
}

function hostOrder(preferredKey, sameGroupOnly) {
  const out = [];
  const preferred = preferredKey || activeKey;
  const pdef = hostDef(preferred);
  uniquePush(out, pdef.key);
  if (pdef.group === 'm') {
    uniquePush(out, 'w');
    uniquePush(out, 'm');
  }
  if (sameGroupOnly) return out;
  for (let i = 0; i < HOST_DEFS.length; i++) uniquePush(out, HOST_DEFS[i].key);
  return out;
}

function markedVodId(hostKey, id) {
  return String(hostKey || activeKey) + '_' + String(id);
}

function parseMarkedVodId(raw) {
  const m = String(raw || '').match(/^([mwzc])_(\d+)$/i);
  if (!m) return null;
  return { key: m[1].toLowerCase(), id: m[2] };
}

/* --------------------------- Cookie / 挑战页 --------------------------- */

function cookieJarKey(url) {
  return splitUrl(url).host.toLowerCase();
}

function jarFor(url) {
  const key = cookieJarKey(url);
  if (!cookieJars[key]) cookieJars[key] = {};
  return cookieJars[key];
}

function setCookie(url, name, value) {
  const jar = jarFor(url);
  jar[String(name)] = String(value);
}

function cookieHeader(url) {
  const jar = cookieJars[cookieJarKey(url)];
  if (!jar) return '';
  const parts = [];
  for (const name in jar) {
    if (!Object.prototype.hasOwnProperty.call(jar, name)) continue;
    parts.push(name + '=' + jar[name]);
  }
  return parts.join('; ');
}

function headerValues(headers, wanted) {
  const out = [];
  if (!headers) return out;
  const want = String(wanted || '').toLowerCase();
  if (typeof headers === 'string') {
    const re = new RegExp('(?:^|\\n)\\s*' + want + '\\s*:\\s*([^\\r\\n]*)', 'ig');
    let m;
    while ((m = re.exec(headers)) !== null) out.push(String(m[1]).trim());
    return out;
  }
  if (Array.isArray(headers)) {
    for (let i = 0; i < headers.length; i++) {
      const nested = headerValues(headers[i], want);
      for (let j = 0; j < nested.length; j++) out.push(nested[j]);
    }
    return out;
  }
  if (typeof headers === 'object') {
    for (const key in headers) {
      if (!Object.prototype.hasOwnProperty.call(headers, key)) continue;
      if (String(key).toLowerCase() !== want) continue;
      const value = headers[key];
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) out.push(String(value[i]));
      } else if (value !== undefined && value !== null) {
        out.push(String(value));
      }
    }
  }
  return out;
}

function absorbCookies(headers, url) {
  const values = headerValues(headers, 'set-cookie');
  for (let i = 0; i < values.length; i++) {
    const parts = values[i].split(/,(?=\s*[^;,=\s]+=)/);
    for (let j = 0; j < parts.length; j++) {
      const first = parts[j].split(';')[0];
      const at = first.indexOf('=');
      if (at <= 0) continue;
      setCookie(url, first.slice(0, at).trim(), first.slice(at + 1).trim());
    }
  }
}

function isChallengePage(html) {
  const s = String(html || '');
  return s.indexOf('pddf_t') >= 0 && (
    /var\s+t\s*=/.test(s) || s.indexOf('document.cookie') >= 0
  );
}

function isBlockedPage(html) {
  const s = String(html || '');
  return isChallengePage(s) || s.indexOf('系统安全验证') >= 0;
}

function extractChallengeToken(html) {
  const s = String(html || '');
  let m = s.match(/var\s+t\s*=\s*["']([^"']+)["']/);
  if (m && m[1]) return m[1];
  m = s.match(/document\.cookie\s*=\s*["'][^"']*pddf_t=([^;"']+)/);
  return m && m[1] ? m[1] : '';
}

function requestHeaders(url, custom) {
  const headers = {
    'User-Agent': UA,
    Referer: originOf(url),
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9',
  };
  if (custom && typeof custom === 'object') {
    for (const key in custom) {
      if (Object.prototype.hasOwnProperty.call(custom, key)) {
        headers[key] = String(custom[key] == null ? '' : custom[key]);
      }
    }
  }
  const cookies = cookieHeader(url);
  if (cookies && !headers.Cookie) headers.Cookie = cookies;
  return headers;
}

async function httpGet(url, customHeaders) {
  try {
    let resp = await req(url, {
      method: 'GET',
      headers: requestHeaders(url, customHeaders),
      timeout: TIMEOUT,
    });
    absorbCookies(resp && resp.headers, url);
    let body = resp && typeof resp.content === 'string' ? resp.content : '';
    if (isChallengePage(body)) {
      const token = extractChallengeToken(body);
      if (token) {
        setCookie(url, 'pddf_t', token);
        resp = await req(url, {
          method: 'GET',
          headers: requestHeaders(url, customHeaders),
          timeout: TIMEOUT,
        });
        absorbCookies(resp && resp.headers, url);
        body = resp && typeof resp.content === 'string' ? resp.content : '';
      }
    }
    return body;
  } catch (e) {
    return '';
  }
}

async function httpPost(url, body, referer) {
  try {
    const headers = {
      'User-Agent': UA,
      'Content-Type': 'application/x-www-form-urlencoded',
      'X-Requested-With': 'XMLHttpRequest',
    };
    if (referer) headers.Referer = referer;
    const resp = await req(url, {
      method: 'POST',
      headers: headers,
      body: body,
      data: body,
      timeout: TIMEOUT,
    });
    return resp && typeof resp.content === 'string' ? resp.content : '';
  } catch (e) {
    return '';
  }
}

/* --------------------------- 页面 / JSON 请求 --------------------------- */

async function fetchPage(pathOrUrl, preferredKey, fresh, sameGroupOnly) {
  if (/^https?:\/\//i.test(pathOrUrl)) {
    const html = await httpGet(pathOrUrl);
    if (!html || isBlockedPage(html)) return null;
    return { html: html, key: keyForHostUrl(pathOrUrl), host: originOf(pathOrUrl) };
  }
  const path = pathOrUrl.charAt(0) === '/' ? pathOrUrl : '/' + pathOrUrl;
  const order = hostOrder(preferredKey, sameGroupOnly);
  for (let i = 0; i < order.length; i++) {
    const def = hostDef(order[i]);
    const url = def.url + path;
    const cacheKey = order[i] + '|' + path;
    if (!fresh && pageCache[cacheKey] && Date.now() - pageCache[cacheKey].time < PAGE_TTL) {
      return {
        html: pageCache[cacheKey].html,
        key: order[i],
        host: originOf(url),
      };
    }
    const html = await httpGet(url);
    if (html && !isBlockedPage(html)) {
      activeKey = order[i];
      pageCache[cacheKey] = { time: Date.now(), html: html };
      return { html: html, key: order[i], host: originOf(url) };
    }
  }
  return null;
}

async function fetchJson(path, preferredKey, fresh, exactOnly) {
  const order = exactOnly ? [preferredKey || activeKey] : hostOrder(preferredKey, false);
  for (let i = 0; i < order.length; i++) {
    const def = hostDef(order[i]);
    const url = def.url + path;
    const cacheKey = order[i] + '|' + path;
    if (!fresh && jsonCache[cacheKey] && Date.now() - jsonCache[cacheKey].time < JSON_TTL) {
      return { data: jsonCache[cacheKey].data, key: order[i], host: originOf(url) };
    }
    const body = await httpGet(url);
    if (!body || isBlockedPage(body)) continue;
    let data = null;
    try {
      data = JSON.parse(body);
    } catch (e) {
      data = null;
    }
    if (!data || typeof data !== 'object') continue;
    activeKey = order[i];
    jsonCache[cacheKey] = { time: Date.now(), data: data };
    return { data: data, key: order[i], host: originOf(url) };
  }
  return null;
}

/* ------------------------------ 分类处理 ------------------------------ */

function resolveClass(tid) {
  const raw = String(tid == null ? '' : tid).trim();
  for (let i = 0; i < CLASSES.length; i++) {
    if (CLASSES[i].type_id === raw) return CLASSES[i];
  }
  for (let i = 0; i < CLASSES.length; i++) {
    if (CLASSES[i].type_name === raw) return CLASSES[i];
  }
  for (let i = 0; i < CLASSES.length; i++) {
    if (raw && CLASSES[i].type_name.indexOf(raw) >= 0) return CLASSES[i];
  }
  const index = Number.parseInt(raw, 10);
  if (Number.isFinite(index) && index >= 1 && index <= CLASSES.length) return CLASSES[index - 1];
  return CLASSES[0];
}

function buildCategoryPath(tid, pg, extend) {
  const route = resolveClass(tid);
  const query = { mid: '1', tid: route.type_id, page: String(pageOf(pg)) };
  if (extend && typeof extend === 'object') {
    const subtype = filterValue(extend['class']);
    const genre = filterValue(extend.genre);
    const area = filterValue(extend.area);
    const lang = filterValue(extend.lang);
    const year = filterValue(extend.year);
    const letter = filterValue(extend.letter);
    const version = filterValue(extend.version);
    const state = filterValue(extend.state);
    const sort = filterValue(extend.sort);
    if (/^\d+$/.test(subtype)) query.tid = subtype;
    if (genre) query['class'] = genre;
    if (area) query.area = area;
    if (lang) query.lang = lang;
    if (year) query.year = year;
    if (letter) query.letter = letter;
    if (version) query.version = version;
    if (state) query.state = state;
    if (sort) query.by = sort;
  }
  return '/ajax/data?' + encodeParams(query);
}

function parseAjaxVods(data, hostKey) {
  const out = [];
  const list = data && Array.isArray(data.list) ? data.list : [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i] || {};
    if (item.vod_id === undefined || item.vod_id === null || item.vod_id === '') continue;
    out.push({
      vod_id: markedVodId(hostKey, item.vod_id),
      vod_name: String(item.vod_name || '').trim(),
      vod_pic: decodeEntities(item.vod_pic || ''),
      vod_remarks: String(item.vod_remarks || '').trim(),
      vod_year: String(item.vod_year || '').trim(),
      vod_actor: String(item.vod_actor || '').trim(),
      vod_director: String(item.vod_director || '').trim(),
      vod_class: String(item.vod_class || '').trim(),
      vod_content: String(item.vod_content || item.vod_blurb || '').trim(),
    });
  }
  return out;
}

/* ------------------------------ 详情解析 ------------------------------ */

function firstMatchText(html, patterns) {
  for (let i = 0; i < patterns.length; i++) {
    const m = html.match(patterns[i]);
    if (m && m[1]) {
      const text = stripTags(m[1]);
      if (text) return text;
    }
  }
  return '';
}

function parseDetailMeta(html, host) {
  let name = firstMatchText(html, [
    /<h3[^>]+class=["'][^"']*slide-info-title[^"']*["'][^>]*>([\s\S]{0,300}?)<\/h3>/i,
    /<div[^>]+class=["'][^"']*this-desc-title[^"']*["'][^>]*>([\s\S]{0,300}?)<\/div>/i,
    /<div[^>]+class=["'][^"']*module-info-heading[^"']*["'][\s\S]{0,800}?<h1[^>]*>([\s\S]{0,300}?)<\/h1>/i,
    /<h1[^>]*>([\s\S]{0,300}?)<\/h1>/i,
  ]);
  if (!name) {
    const title = firstMatchText(html, [/<title[^>]*>([\s\S]{0,500}?)<\/title>/i]);
    const m = title.match(/《([^》]+)》/);
    if (m) name = m[1];
  }

  let pic = '';
  const bg = html.match(/this-pic-bj[^>]*background-image\s*:\s*url\((['"]?)([^'")]+)\1\)/i);
  if (bg && bg[2]) pic = resolveUrl(host, decodeEntities(bg[2]));
  if (!pic) {
    const im = html.match(/<img[^>]+(?:data-src|data-original|src)=["']([^"']+)["'][^>]*>/i);
    if (im && im[1] && im[1].indexOf('/null.jpg') < 0) pic = resolveUrl(host, decodeEntities(im[1]));
  }

  let content = firstMatchText(html, [
    /<div[^>]+id=["']height_limit["'][^>]*>([\s\S]{0,12000}?)<\/div>/i,
    /<div[^>]+class=["'][^"']*module-info-introduction-content[^"']*["'][^>]*>([\s\S]{0,12000}?)<\/div>/i,
  ]);
  if (!content) {
    const meta = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["'][^>]*>/i);
    if (!meta) meta = html.match(/<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["'][^>]*>/i);
    if (meta) content = stripTags(decodeEntities(meta[1]));
  }

  const year = firstMatchText(html, [
    /<span[^>]+class=["'][^"']*this-desc-tags[^"']*["'][^>]*>([\s\S]{0,1000}?)<\/span>/i,
  ]);

  return { name: name, pic: pic, content: content, year: year };
}

function cleanLineName(text, index) {
  let html = String(text == null ? '' : text);
  html = html.replace(/<span[^>]*class=["'][^"']*(?:badge|count)[^"']*["'][^>]*>[\s\S]*?<\/span>/gi, '');
  let name = stripTags(html).replace(/\(\s*\d+\s*\)\s*$/, '').trim();
  name = name.replace(/\s+/g, '');
  if (!name) name = '线路' + (index + 1);
  return name;
}

function parseLineNames(html) {
  const names = [];

  // 新模板（赞赞/mx）：线路名在 mx-anthology-tab-label，优先按它解析。
  if (html.indexOf('mx-anthology-tab-label') >= 0) {
    const bRe = /<button[^>]+class=["'][^"']*mx-anthology-tab[^"']*["'][^>]*>([\s\S]*?)<\/button>/gi;
    let m;
    while ((m = bRe.exec(html)) !== null) {
      const label = m[1].match(/<span[^>]+class=["'][^"']*mx-anthology-tab-label[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
      names.push(cleanLineName(label ? label[1] : m[1], names.length));
    }
    if (names.length) return names;
  }

  // 旧模板：只认 class token 恰好为 anthology-tab 的容器，避免误命中 mx-anthology-tabs。
  const divRe = /<div[^>]+class=["']([^"']*)["'][^>]*>/gi;
  let m;
  let tabStart = -1;
  let tabBodyStart = -1;
  while ((m = divRe.exec(html)) !== null) {
    const tokens = m[1].split(/\s+/);
    if (tokens.indexOf('anthology-tab') >= 0) {
      tabStart = m.index;
      tabBodyStart = divRe.lastIndex;
      break;
    }
  }
  if (tabStart >= 0) {
    const listAt = html.indexOf('anthology-list', tabBodyStart);
    const tabHtml = html.slice(tabBodyStart, listAt > tabBodyStart ? listAt : tabBodyStart + 8000);
    const aRe = /<a[^>]*>([\s\S]*?)<\/a>/gi;
    while ((m = aRe.exec(tabHtml)) !== null) {
      names.push(cleanLineName(m[1], names.length));
    }
  }
  return names;
}

function extractBlocks(html, className) {
  const blocks = [];
  const re = /<div[^>]+class=["']([^"']*)["'][^>]*>/gi;
  const starts = [];
  let m;
  while ((m = re.exec(html)) !== null) {
    const tokens = m[1].split(/\s+/);
    if (tokens.indexOf(className) >= 0) {
      starts.push({ start: m.index, end: re.lastIndex });
    }
  }
  for (let i = 0; i < starts.length; i++) {
    const stop = i + 1 < starts.length ? starts[i + 1].start : html.length;
    blocks.push(html.slice(starts[i].end, stop));
  }
  return blocks;
}

function episodeLabel(raw) {
  const text = stripTags(raw);
  if (/^\d+$/.test(text)) return '第' + String(Number.parseInt(text, 10)) + '集';
  return text || '正片';
}

function episodeSort(a, b) {
  const ma = String(a.url || '').match(/\/play\/(\d+)-(\d+)-(\d+)\.html/i);
  const mb = String(b.url || '').match(/\/play\/(\d+)-(\d+)-(\d+)\.html/i);
  const na = ma ? Number.parseInt(ma[3], 10) : 0;
  const nb = mb ? Number.parseInt(mb[3], 10) : 0;
  if (na !== nb) return na - nb;
  return String(a.label || '').localeCompare(String(b.label || ''));
}

function parseEpisodes(block, host, detailId) {
  const out = [];
  const re = /<a[^>]+href=["']([^"']*\/play\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const seen = {};
  let m;
  while ((m = re.exec(block)) !== null) {
    const href = decodeEntities(m[1]);
    if (!/\/play\//i.test(href)) continue;
    let url = resolveUrl(host, href);
    url = addQuery(url, 'd', detailId);
    if (seen[url]) continue;
    seen[url] = true;
    out.push({ label: episodeLabel(m[2]), url: url });
  }
  out.sort(episodeSort);
  return out;
}

function parseDetailLines(html, host, detailId) {
  const names = parseLineNames(html);
  let blocks = extractBlocks(html, 'anthology-list-box');
  if (!blocks.length) blocks = extractBlocks(html, 'mx-anthology-panel');
  const froms = [];
  const urls = [];
  for (let i = 0; i < blocks.length; i++) {
    const episodes = parseEpisodes(blocks[i], host, detailId);
    if (!episodes.length) continue;
    const parts = [];
    for (let j = 0; j < episodes.length; j++) {
      parts.push(episodes[j].label + '$' + episodes[j].url);
    }
    froms.push(names[i] || ('线路' + (i + 1)));
    urls.push(parts.join('#'));
  }
  return { from: froms, url: urls };
}

/* ------------------------------ 播放器 ------------------------------ */

function extractBalancedJson(html, marker) {
  const at = html.indexOf(marker);
  if (at < 0) return null;
  const start = html.indexOf('{', at);
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < html.length; i++) {
    const c = html.charAt(i);
    if (inString) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) {
        const raw = html.slice(start, i + 1);
        try {
          return JSON.parse(raw);
        } catch (e) {
          try {
            return JSON.parse(raw.replace(/\\\//g, '/'));
          } catch (e2) {
            return null;
          }
        }
      }
    }
  }
  return null;
}

function parsePlayerData(html) {
  return extractBalancedJson(String(html || ''), 'player_aaaa=');
}

function percentDecode(text) {
  try {
    return decodeURIComponent(String(text || ''));
  } catch (e) {
    return String(text || '');
  }
}

function base64Decode(text) {
  const input = String(text || '').replace(/\s+/g, '');
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
  let output = '';
  let i = 0;
  while (i < input.length) {
    const enc1 = chars.indexOf(input.charAt(i++));
    const enc2 = chars.indexOf(input.charAt(i++));
    const enc3 = chars.indexOf(input.charAt(i++));
    const enc4 = chars.indexOf(input.charAt(i++));
    if (enc1 < 0 || enc2 < 0) break;
    output += String.fromCharCode((enc1 << 2) | (enc2 >> 4));
    if (enc3 !== 64 && enc3 >= 0) output += String.fromCharCode(((enc2 & 15) << 4) | (enc3 >> 2));
    if (enc4 !== 64 && enc4 >= 0) output += String.fromCharCode(((enc3 & 3) << 6) | enc4);
  }
  try {
    return decodeURIComponent(escape(output));
  } catch (e) {
    return output;
  }
}

function decodePlayUrl(url, encrypt) {
  let out = String(url == null ? '' : url).replace(/\\\//g, '/');
  const mode = Number(encrypt) || 0;
  if (mode === 1) {
    out = percentDecode(out);
    if (/%[0-9a-fA-F]{2}/.test(out)) out = percentDecode(out);
    return out;
  }
  if (mode === 2) {
    const raw = base64Decode(out);
    return /%[0-9a-fA-F]{2}/.test(raw) ? percentDecode(raw) : raw;
  }
  return out;
}

function isDemoUrl(url) {
  const u = String(url || '').toLowerCase();
  if (!u) return true;
  return u.indexOf('/demo/') >= 0 || u.indexOf('yun.jiexicn.top') >= 0 || u.indexOf('example.com') >= 0;
}

function guessFormat(url) {
  const low = String(url || '').toLowerCase().split('?')[0];
  if (low.indexOf('.m3u8') >= 0 || low.indexOf('/m3u8') >= 0) return MIME_HLS;
  if (low.indexOf('.mpd') >= 0) return 'application/dash+xml';
  if (low.indexOf('.mp4') >= 0 || low.indexOf('/mp4') >= 0) return 'video/mp4';
  return '';
}

async function probeMedia(url) {
  try {
    const resp = await req(url, {
      method: 'GET',
      headers: { 'User-Agent': UA },
      timeout: TIMEOUT,
    });
    const code = Number((resp && resp.code) || 0);
    const text = resp && typeof resp.content === 'string' ? resp.content : '';
    const trimmed = text.replace(/^\s+/, '');
    if (trimmed.indexOf('#EXTM3U') === 0) return { ok: true, format: MIME_HLS, code: code };
    const head = text.slice(0, 256);
    if (head.indexOf('ftyp') >= 0) return { ok: true, format: 'video/mp4', code: code };
    const lower = text.toLowerCase();
    const looksError =
      lower.indexOf('<html') >= 0 || lower.indexOf('<!doctype') >= 0 ||
      lower.indexOf('payment required') >= 0 || lower.indexOf('deployment_disabled') >= 0 ||
      lower.indexOf('error code') >= 0;
    return { ok: false, fatal: code >= 400 || looksError, code: code };
  } catch (e) {
    return { ok: false, fatal: false, code: 0 };
  }
}

async function followToStable(url) {
  let cur = String(url || '');
  if (!/^https?:\/\//i.test(cur)) return '';
  for (let hop = 0; hop < 4; hop++) {
    let location = '';
    let code = 0;
    let body = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const resp = await req(cur, {
          method: 'GET',
          headers: { 'User-Agent': UA },
          redirect: 0,
          timeout: TIMEOUT,
        });
        code = Number((resp && resp.code) || 0);
        body = resp && typeof resp.content === 'string' ? resp.content : '';
        location = headerValues(resp && resp.headers, 'location')[0] || '';
        if (code === 200 || (code >= 300 && code < 400 && location)) break;
      } catch (e) {
        location = '';
      }
    }
    if (code === 200) {
      if (body.replace(/^\s+/, '').indexOf('#EXTM3U') === 0) return cur;
      return '';
    }
    if (!location) return '';
    cur = location;
  }
  return '';
}

async function loadPlayerConfig(hostKey, host) {
  const key = hostKey || keyForHostUrl(host) || activeKey;
  const cached = playerConfigCache[key];
  if (cached && Date.now() - cached.time < CONFIG_TTL) return cached.html;
  let html = '';
  try {
    html = await httpGet(host + '/static/js/playerconfig.js');
  } catch (e) {
    html = '';
  }
  if (html && html.indexOf('player_list') >= 0) {
    playerConfigCache[key] = { time: Date.now(), html: html };
    return html;
  }
  return cached ? cached.html : '';
}

function parseInterfaceOf(from, configHtml) {
  const code = String(from == null ? '' : from);
  if (configHtml) {
    const escaped = code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp('"' + escaped + '"\\s*:\\s*\\{[^{}]{0,500}?"parse"\\s*:\\s*"([^"]*)"', 'i');
    const m = re.exec(configHtml);
    if (m) return String(m[1] || '').replace(/\\\//g, '/');
  }
  return PLAY_PARSE_MAP[code] || '';
}

function addParseCandidate(arr, value) {
  const v = String(value == null ? '' : value).trim();
  if (v && arr.indexOf(v) < 0) arr.push(v);
}

function parseInterfaceCandidates(from, flag, configHtml) {
  const out = [];
  const code = String(from == null ? '' : from);
  const name = String(flag == null ? '' : flag).toLowerCase();
  const is4k = name.indexOf('4k') >= 0 || name.indexOf('至臻') >= 0 || /4k/i.test(code);
  const is2k = name.indexOf('2k') >= 0 || /2k/i.test(code);
  if (is4k) addParseCandidate(out, PARSE_API_4K);
  if (is2k) addParseCandidate(out, PARSE_API_2K);
  addParseCandidate(out, parseInterfaceOf(code, configHtml));
  addParseCandidate(out, PLAY_PARSE_MAP[code]);
  if (!is2k) addParseCandidate(out, PARSE_API_2K);
  if (!is4k) addParseCandidate(out, PARSE_API_4K);
  return out;
}

function parseTokenInfo(html) {
  if (!html) return null;
  const te = html.match(/data-te=["']([^"']+)["']/i);
  const bt = html.match(/data-bt=["']([^"']+)["']/i);
  if (!te || !te[1]) return null;
  return { token: te[1], basePath: bt ? bt[1] : '' };
}

async function fetchParsePage(pageUrl, siteOrigin) {
  let html = await httpGet(pageUrl, {
    'User-Agent': UA,
    Referer: siteOrigin,
    Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
  });
  let info = parseTokenInfo(html);
  if (!info) {
    html = await httpGet(pageUrl, {
      'User-Agent': UA,
      Referer: LEGACY_PARSE_REFERER,
      Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
    });
    info = parseTokenInfo(html);
  }
  return info;
}

function buildParserPageUrl(parseBase, code) {
  const encoded = encodeURIComponent(code);
  if (/(?:[?&]url=)/.test(parseBase)) {
    return parseBase.replace(/([?&]url=)[^&]*/, '$1' + encoded);
  }
  return parseBase + (parseBase.indexOf('?') >= 0 ? '&' : '?') + 'url=' + encoded;
}

async function resolveShortCodeOnce(code, parseBase, siteOrigin) {
  if (!code || !parseBase) return '';
  const pageUrl = buildParserPageUrl(parseBase, code);
  const info = await fetchParsePage(pageUrl, siteOrigin);
  if (!info) return '';

  let api = parseBase.replace(/[?#].*$/, '') + 'mplayer.php';
  if (info.basePath) {
    const om = parseBase.match(/^([A-Za-z][A-Za-z0-9+.\-]*:\/\/[^\/?#]+)/);
    if (om) {
      const bp = info.basePath.charAt(0) === '/' ? info.basePath : '/' + info.basePath;
      api = om[1] + bp + 'mplayer.php';
    }
  }
  const body = 'url=' + encodeURIComponent(code) + '&token=' + encodeURIComponent(info.token);
  const text = await httpPost(api, body, pageUrl);
  if (!text || /"msg"\s*:\s*"f4"/i.test(text)) return '';
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    const m = text.match(/"url"\s*:\s*"([^"]+)"/i);
    parsed = m ? { url: m[1] } : null;
  }
  if (!parsed || !parsed.url) return '';
  const real = String(parsed.url || '').replace(/\\\//g, '/');
  if (!/^https?:\/\//i.test(real) || isDemoUrl(real)) return '';
  const stable = await followToStable(real);
  return stable || real;
}

async function resolveShortCode(code, bases, siteOrigin) {
  for (let i = 0; i < bases.length; i++) {
    const resolved = await resolveShortCodeOnce(code, bases[i], siteOrigin);
    if (!resolved) continue;
    const probe = await probeMedia(resolved);
    if (probe.ok) return { url: resolved, format: probe.format || guessFormat(resolved) };
  }
  return null;
}

async function resolveEpisode(url, flag) {
  const html = await httpGet(url);
  if (!html || isBlockedPage(html)) return null;
  const data = parsePlayerData(html);
  if (!data || !data.url) return null;
  const real = decodePlayUrl(data.url, data.encrypt);
  if (!real) return null;
  if (/^https?:\/\//i.test(real)) {
    if (isDemoUrl(real)) return null;
    const probe = await probeMedia(real);
    if (probe.ok) return { url: real, format: probe.format || guessFormat(real) };
    return null;
  }
  const hostKey = keyForHostUrl(url);
  const host = originOf(url);
  const config = await loadPlayerConfig(hostKey, host);
  const bases = parseInterfaceCandidates(data.from, flag, config);
  return await resolveShortCode(real, bases, host);
}

async function fallbackSameEpisode(rawUrl, flag) {
  try {
    const u = splitUrl(rawUrl);
    const pm = String(rawUrl).match(/\/play\/(\d+)-(\d+)-(\d+)\.html/i);
    if (!pm) return null;
    const currentSid = pm[2];
    const nid = pm[3];
    let detailId = '';
    const qm = String(u.query || '').match(/(?:^|[?&])d=(\d+)/i);
    if (qm) detailId = qm[1];
    if (!detailId) detailId = pm[1];

    const hostKey = keyForHostUrl(rawUrl) || activeKey;
    const detail = await fetchPage('/detail/' + detailId + '.html', hostKey, false, true);
    if (!detail) return null;
    const lines = parseDetailLines(detail.html, detail.host, detailId);
    const order = [];
    const lowerFlag = String(flag || '').toLowerCase();
    const sameQuality = function (name) {
      const n = String(name || '').toLowerCase();
      if (lowerFlag.indexOf('4k') >= 0 || lowerFlag.indexOf('至臻') >= 0) {
        return n.indexOf('4k') >= 0 || n.indexOf('至臻') >= 0;
      }
      if (lowerFlag.indexOf('2k') >= 0) return n.indexOf('2k') >= 0;
      return false;
    };
    for (let i = 0; i < lines.from.length; i++) if (sameQuality(lines.from[i])) order.push(i);
    for (let i = 0; i < lines.from.length; i++) if (!sameQuality(lines.from[i])) order.push(i);

    for (let oi = 0; oi < order.length; oi++) {
      const i = order[oi];
      const episodes = String(lines.url[i] || '').split('#');
      let target = '';
      for (let e = 0; e < episodes.length; e++) {
        const parts = episodes[e].split('$');
        const epUrl = parts[1] || '';
        const em = epUrl.match(/\/play\/(\d+)-(\d+)-(\d+)\.html/i);
        if (em && em[3] === nid) {
          target = epUrl;
          if (em[2] !== currentSid) break;
        }
      }
      if (!target) continue;
      const targetMatch = target.match(/\/play\/(\d+)-(\d+)-(\d+)\.html/i);
      if (targetMatch && targetMatch[2] === currentSid) continue;
      const resolved = await resolveEpisode(target, flag);
      if (resolved) return { url: resolved.url, format: resolved.format, from: lines.from[i] };
    }
    return null;
  } catch (e) {
    return null;
  }
}

function playResult(url, format, message) {
  if (!url) {
    return JSON.stringify({
      parse: 0,
      url: '',
      msg: message || '解析失败，请更换线路后重试',
    });
  }
  const out = {
    parse: 0,
    url: url,
    header: { 'User-Agent': UA },
  };
  out.Header = out.header;
  out.format = format || guessFormat(url) || MIME_HLS;
  if (message) out.msg = message;
  return JSON.stringify(out);
}

/* ------------------------------ 本地搜索 ------------------------------ */

async function loadSearchIndex() {
  if (Date.now() - searchIndexCache.time < SEARCH_TTL && searchIndexCache.items.length) {
    return searchIndexCache;
  }
  for (let h = 0; h < HOST_DEFS.length; h++) {
    const hostKey = HOST_DEFS[h].key;
    const first = await fetchJson('/ajax/data?mid=1&tid=2&page=1', hostKey, true, true);
    if (!first || !first.data || Number(first.data.code) !== 1) continue;
    const actualKey = first.key || hostKey;
    const items = [];
    const seen = {};
    for (let c = 0; c < CLASSES.length; c++) {
      const tid = CLASSES[c].type_id;
      for (let pg = 1; pg <= SEARCH_PAGES_PER_CLASS; pg++) {
        const res = pg === 1 && c === 2 ? first : await fetchJson('/ajax/data?mid=1&tid=' + tid + '&page=' + pg, actualKey, true, true);
        if (!res || !res.data || Number(res.data.code) !== 1) break;
        const list = Array.isArray(res.data.list) ? res.data.list : [];
        for (let i = 0; i < list.length; i++) {
          const item = list[i] || {};
          if (!item.vod_id) continue;
          const id = String(item.vod_id);
          if (seen[id]) continue;
          seen[id] = true;
          items.push({
            vod_id: markedVodId(actualKey, id),
            vod_name: String(item.vod_name || ''),
            vod_pic: decodeEntities(item.vod_pic || ''),
            vod_remarks: String(item.vod_remarks || ''),
            blob: [
              String(item.vod_name || ''),
              String(item.vod_sub || ''),
              String(item.vod_actor || ''),
              String(item.vod_director || ''),
              String(item.vod_tag || ''),
              String(item.vod_class || ''),
            ].join(' ').toLowerCase(),
          });
        }
        if (pg >= Number(res.data.pagecount || 1)) break;
      }
    }
    if (items.length) {
      searchIndexCache = { time: Date.now(), hostKey: actualKey, items: items };
      return searchIndexCache;
    }
  }
  searchIndexCache = { time: Date.now(), hostKey: '', items: [] };
  return searchIndexCache;
}

/* -------------------------------- 路由 -------------------------------- */

function init(cfg) {
  try {
    for (const key in pageCache) {
      if (Object.prototype.hasOwnProperty.call(pageCache, key)) delete pageCache[key];
    }
    for (const key in jsonCache) {
      if (Object.prototype.hasOwnProperty.call(jsonCache, key)) delete jsonCache[key];
    }
    for (const key in playerConfigCache) {
      if (Object.prototype.hasOwnProperty.call(playerConfigCache, key)) delete playerConfigCache[key];
    }
    searchIndexCache = { time: 0, hostKey: '', items: [] };
    activeKey = 'm';
  } catch (e) {
    // 忽略
  }
  console.log('[' + SITE_NAME + '] v' + VERSION + ' init');
  return true;
}

async function home() {
  return JSON.stringify({ class: CLASSES, filters: {} });
}

async function homeVod() {
  try {
    let res = await fetchJson('/ajax/data?mid=1&tid=2&page=1', activeKey, false);
    let list = res ? parseAjaxVods(res.data, res.key) : [];
    if (!list.length) {
      res = await fetchJson('/ajax/data?mid=1&tid=1&page=1', activeKey, false);
      list = res ? parseAjaxVods(res.data, res.key) : [];
    }
    markVersion(list);
    return JSON.stringify({ list: list });
  } catch (e) {
    return JSON.stringify({ list: [diagnosticVod('推荐接口请求失败：' + String(e || ''))] });
  }
}

async function category(tid, pg, extend) {
  const page = pageOf(pg);
  try {
    const path = buildCategoryPath(tid, page, extend);
    const res = await fetchJson(path, activeKey, false);
    if (!res || !res.data || Number(res.data.code) !== 1) {
      return JSON.stringify({
        page: page,
        pagecount: 1,
        limit: 10,
        total: 1,
        list: [diagnosticVod('分类 JSON 接口暂时不可用，请稍后重试或切换备用域名。')],
      });
    }
    const data = res.data;
    const list = parseAjaxVods(data, res.key);
    markVersion(list);
    return JSON.stringify({
      page: Number(data.page) || page,
      pagecount: Number(data.pagecount) || 1,
      limit: Number(data.limit) || list.length || 10,
      total: Number(data.total) || list.length,
      list: list,
    });
  } catch (e) {
    return JSON.stringify({
      page: page,
      pagecount: 1,
      limit: 10,
      total: 1,
      list: [diagnosticVod('分类请求异常：' + String(e || ''))],
    });
  }
}

async function detail(id) {
  try {
    let raw = id;
    if (Array.isArray(raw)) raw = raw.length ? raw[0] : '';
    raw = String(raw == null ? '' : raw).trim();
    const marked = parseMarkedVodId(raw);
    const digits = raw.match(/(\d+)/);
    const vodId = marked ? marked.id : (digits ? digits[1] : raw.replace(/[^0-9]/g, ''));
    const hostKey = marked ? marked.key : activeKey;
    if (!vodId) return JSON.stringify({ list: [diagnosticVod('缺少影片 ID')] });

    const res = await fetchPage('/detail/' + vodId + '.html', hostKey, false, true);
    if (!res) {
      return JSON.stringify({
        list: [diagnosticVod('详情页获取失败：主机 ' + hostKey + ' 暂时不可用。')],
      });
    }
    const meta = parseDetailMeta(res.html, res.host);
    const lines = parseDetailLines(res.html, res.host, vodId);
    const vod = {
      vod_id: markedVodId(res.key, vodId),
      vod_name: meta.name || ('影片 ' + vodId),
      vod_pic: meta.pic,
      vod_remarks: lines.from.length ? lines.from.length + ' 条线路' : '未解析到线路',
      vod_year: meta.year,
      vod_content: meta.content,
      vod_play_from: lines.from.join('$$$'),
      vod_play_url: lines.url.join('$$$'),
    };
    return JSON.stringify({ list: [vod] });
  } catch (e) {
    return JSON.stringify({ list: [diagnosticVod('详情解析异常：' + String(e || ''))] });
  }
}

async function play(flag, id) {
  try {
    let raw = id;
    if (Array.isArray(raw)) raw = raw.length ? raw[0] : '';
    raw = String(raw == null ? '' : raw).trim();
    if (!raw) return playResult('', '', '缺少播放地址');

    let target = raw;
    if (!/^https?:\/\//i.test(target)) {
      const marked = parseMarkedVodId(target);
      const def = hostDef(marked ? marked.key : activeKey);
      if (target.charAt(0) === '/') {
        target = def.url + target;
      } else if (/^play\//i.test(target)) {
        target = def.url + '/' + target;
      } else if (/^\d+-\d+-\d+$/.test(target)) {
        target = def.url + '/play/' + target + '.html';
      } else {
        const digits = target.match(/(\d+)/);
        const fallbackId = digits ? digits[1] : target.replace(/[^0-9]/g, '');
        target = def.url + '/play/' + fallbackId + '.html';
      }
    }

    const resolved = await resolveEpisode(target, flag);
    if (resolved) return playResult(resolved.url, resolved.format);

    const fallback = await fallbackSameEpisode(target, flag);
    if (fallback) {
      return playResult(
        fallback.url,
        fallback.format,
        '原线路（' + String(flag || '未知') + '）解析失效，已切换「' + String(fallback.from || '其它线路') + '」同集'
      );
    }
    return playResult('', '', '当前线路与备用线路均解析失败，请稍后重试');
  } catch (e) {
    return playResult('', '', '播放解析异常：' + String(e || ''));
  }
}

async function search(wd, quick, pg) {
  const page = pageOf(pg);
  const keyword = String(wd == null ? '' : wd).trim().replace(/\s+/g, '').toLowerCase();
  if (!keyword) {
    return JSON.stringify({ page: page, pagecount: 1, limit: 20, total: 0, list: [] });
  }
  try {
    const index = await loadSearchIndex();
    if (!index.items.length) {
      return JSON.stringify({
        page: page,
        pagecount: 1,
        limit: 20,
        total: 1,
        list: [diagnosticVod('站点搜索被验证码拦截，本地索引也暂时不可用。')],
      });
    }
    const hits = [];
    for (let i = 0; i < index.items.length; i++) {
      const item = index.items[i];
      if (String(item.vod_name || '').replace(/\s+/g, '').toLowerCase().indexOf(keyword) >= 0 ||
          String(item.blob || '').replace(/\s+/g, '').indexOf(keyword) >= 0) {
        hits.push(item);
      }
    }
    const pageSize = 20;
    const pageCount = Math.max(1, Math.ceil(hits.length / pageSize));
    const start = (page - 1) * pageSize;
    const list = hits.slice(start, start + pageSize).map(function (item) {
      return {
        vod_id: item.vod_id,
        vod_name: item.vod_name,
        vod_pic: item.vod_pic,
        vod_remarks: item.vod_remarks,
      };
    });
    markVersion(list);
    return JSON.stringify({
      page: page,
      pagecount: pageCount,
      limit: pageSize,
      total: hits.length,
      list: list,
    });
  } catch (e) {
    return JSON.stringify({
      page: page,
      pagecount: 1,
      limit: 20,
      total: 1,
      list: [diagnosticVod('搜索索引异常：' + String(e || ''))],
    });
  }
}

/* -------------------------------- 导出 -------------------------------- */

export function __jsEvalReturn() {
  return { init, home, homeVod, category, detail, play, search };
}
