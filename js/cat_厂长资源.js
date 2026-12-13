/*
 * 4kcz.com / 厂长资源（CZZY）App 端 cat 源
 * Version: 1.0
 *
 * 契约：
 * - App 端 QuickJS，六个路由全部返回 JSON 字符串。
 * - 不依赖首页 HTML；分类表内置，避免主站首页的 SafeLine WAF 误拦。
 * - 列表/搜索/详情/播放均从站内真实页面解析。
 */

const VERSION = '1.0';
const SITE_NAME = '厂长资源';
const UA =
  'Mozilla/5.0 (Linux; Android 13; SM-S9080) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const TIMEOUT = 12000;
const HTML_TTL = 180000;
const MIME_HLS = 'application/vnd.apple.mpegurl';
const MIME_MP4 = 'video/mp4';

const HOSTS = [
  'https://www.4kcz.com',
  'https://4kcz.com',
  'https://www.cz4k.com',
  'https://cz4k.com',
  'https://www.czzy.top',
  'https://czzy.top',
];

const CLASSES = [
  { type_id: 'gcj', type_name: '国产剧' },
  { type_id: 'movie_bt', type_name: '全部影片' },
  { type_id: 'zuixindianying', type_name: '最新电影' },
  { type_id: 'dongmanjuchangban', type_name: '剧场版' },
  { type_id: 'meijutt', type_name: '美剧' },
  { type_id: 'hanjutv', type_name: '韩剧' },
  { type_id: 'riju', type_name: '日剧' },
  { type_id: 'fanju', type_name: '番剧' },
  { type_id: 'dbtop250', type_name: '豆瓣Top250' },
  { type_id: 'gaofenyingshi', type_name: '高分影视' },
  { type_id: 'huayudianying', type_name: '华语电影' },
  { type_id: 'oumeidianying', type_name: '欧美电影' },
  { type_id: 'hanguodianying', type_name: '韩国电影' },
  { type_id: 'ribendianying', type_name: '日本电影' },
  { type_id: 'yindudianying', type_name: '印度电影' },
  { type_id: 'eluosidianying', type_name: '俄罗斯电影' },
  { type_id: 'jianadadianying', type_name: '加拿大电影' },
  { type_id: 'movie_bt_view_cat/fjj', type_name: '追番计划' },
  { type_id: 'movie_bt_view_cat/pvyugao', type_name: 'PV预告' },
  { type_id: 'movie_bt_series/dyy', type_name: '电影系列' },
  { type_id: 'movie_bt_series/guochanju', type_name: '精品国产剧' },
  { type_id: 'movie_bt_series/mj', type_name: '精品美剧' },
  { type_id: 'movie_bt_series/hj', type_name: '精品韩剧' },
  { type_id: 'movie_bt_series/rj', type_name: '精品日剧' },
  { type_id: 'movie_bt_series/hwj', type_name: '海外剧其他' },
];

let activeHost = HOSTS[0];
const pageCache = {};

/* ------------------------- 纯 JS URL 工具 ------------------------- */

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
  if (!u.host) return activeHost + '/';
  return (u.scheme || 'https') + '://' + u.host + '/';
}

function pathWithQuery(url) {
  const u = splitUrl(url);
  if (!u.host) return String(url || '');
  return u.path + (u.query || '');
}

function encodeHttpUrl(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  const u = splitUrl(s);
  if (!u.host) return s;
  let path = u.path || '/';
  if (/[^\x20-\x7e]/.test(path) || path.indexOf(' ') >= 0) {
    try {
      path = encodeURI(path);
    } catch (e) {
      // 保留原路径
    }
  }
  return (u.scheme || 'https') + '://' + u.host + path + (u.query || '') + (u.hash || '');
}

/* ------------------------------ 基础工具 ------------------------------ */

function decodeEntities(text) {
  const amp = String.fromCharCode(38);
  const quot = String.fromCharCode(34);
  const apos = String.fromCharCode(39);
  const lt = String.fromCharCode(60);
  const gt = String.fromCharCode(62);
  let s = String(text == null ? '' : text);
  s = s.replace(new RegExp(amp + 'amp;', 'gi'), amp);
  s = s.replace(new RegExp(amp + 'quot;', 'gi'), quot);
  s = s.replace(new RegExp(amp + 'apos;', 'gi'), apos);
  s = s.replace(new RegExp(amp + 'lt;', 'gi'), lt);
  s = s.replace(new RegExp(amp + 'gt;', 'gi'), gt);
  s = s.replace(new RegExp(amp + 'nbsp;', 'gi'), ' ');
  s = s.replace(new RegExp(amp + '#(\\d+);', 'g'), function (_, n) {
    return String.fromCharCode(parseInt(n, 10));
  });
  return s;
}

function stripTags(html) {
  return decodeEntities(
    String(html == null ? '' : html)
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

function pageOf(value) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

function siteHeaders(url) {
  return {
    'User-Agent': UA,
    Referer: originOf(url),
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9',
  };
}

function videoHeader() {
  return { 'User-Agent': UA };
}

function guessFormat(url, typeHint) {
  const s = String(url || '').toLowerCase();
  const hint = String(typeHint || '').toLowerCase();
  if (hint === 'hls' || hint === 'm3u8' || s.indexOf('.m3u8') >= 0 || s.indexOf('/hls') >= 0) {
    return MIME_HLS;
  }
  if (hint === 'mp4' || hint === 'video/mp4') return MIME_MP4;
  if (s.indexOf('.mp4') >= 0 || s.indexOf('mime_type=video_mp4') >= 0 || s.indexOf('video%2Fmp4') >= 0) {
    return MIME_MP4;
  }
  return '';
}

function markVersion(list) {
  if (Array.isArray(list) && list.length) {
    const first = list[0];
    const marker = 'v' + VERSION;
    const remark = String(first.vod_remarks || '');
    if (remark.indexOf(marker) < 0) first.vod_remarks = (remark + ' ' + marker).trim();
  }
}

function diagnosticCard(reason) {
  return {
    vod_id: 'diagnostic',
    vod_name: SITE_NAME + '：暂时取不到数据',
    vod_pic: '',
    vod_remarks: 'v' + VERSION + ' 点开查看',
    vod_content: String(reason || '请求失败，请稍后重试或切换网络。'),
    vod_play_from: '诊断',
    vod_play_url: '',
  };
}

function uniqueById(list) {
  const out = [];
  const seen = {};
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    const id = String(item.vod_id || '');
    if (!id) continue;
    if (!seen[id]) {
      seen[id] = true;
      out.push(item);
    } else {
      const old = out[seen[id] - 1];
      if (!old.vod_pic && item.vod_pic) old.vod_pic = item.vod_pic;
      if (!old.vod_remarks && item.vod_remarks) old.vod_remarks = item.vod_remarks;
      if (!old.vod_name && item.vod_name) old.vod_name = item.vod_name;
    }
  }
  return out;
}

/* ------------------------------ 请求层 ------------------------------ */

function isWafPage(html) {
  const s = String(html || '');
  return s.indexOf('slg-bg') >= 0 || s.indexOf('SafeLine WAF') >= 0 || s.indexOf('window.product_data') >= 0;
}

async function requestText(url, headers, timeout) {
  try {
    const resp = await req(url, {
      method: 'GET',
      headers: headers || siteHeaders(url),
      timeout: timeout || TIMEOUT,
    });
    if (!resp) return { code: 0, html: '' };
    return {
      code: Number.parseInt(String(resp.code || 0), 10) || 0,
      html: typeof resp.content === 'string' ? resp.content : '',
    };
  } catch (e) {
    return { code: 0, html: '' };
  }
}

async function getPage(pathOrUrl) {
  const isFull = /^https?:\/\//i.test(pathOrUrl);
  const path = isFull ? pathOrUrl : pathOrUrl.charAt(0) === '/' ? pathOrUrl : '/' + pathOrUrl;
  const url = isFull ? path : activeHost + path;
  const hit = pageCache[url];
  if (hit && Date.now() - hit.t < HTML_TTL) return hit.html;

  let body = '';
  const first = await requestText(url, siteHeaders(url), TIMEOUT);
  if (first.code >= 200 && first.code < 400 && first.html && !isWafPage(first.html)) {
    body = first.html;
  }

  if (!body && !isFull) {
    for (let i = 0; i < HOSTS.length; i++) {
      const host = HOSTS[i];
      if (host === activeHost) continue;
      const fallbackUrl = host + path;
      const resp = await requestText(fallbackUrl, siteHeaders(fallbackUrl), TIMEOUT);
      if (resp.code >= 200 && resp.code < 400 && resp.html && !isWafPage(resp.html)) {
        activeHost = host;
        body = resp.html;
        break;
      }
    }
  }

  // SafeLine 对同一 TLS 指纹存在短时误判；第一轮全失败时再试一次当前地址。
  if (!body && !isFull) {
    const retry = await requestText(url, siteHeaders(url), TIMEOUT);
    if (retry.code >= 200 && retry.code < 400 && retry.html && !isWafPage(retry.html)) body = retry.html;
  }

  if (body) pageCache[url] = { t: Date.now(), html: body };
  return body;
}

/* ------------------------------ 列表解析 ------------------------------ */

function listRegion(html) {
  const s = String(html || '');
  const markers = [
    'class="bt_img mi_ne_kd mrb"',
    "class='bt_img mi_ne_kd mrb'",
    'class="bt_img mi_ne_kd search_list"',
    "class='bt_img mi_ne_kd search_list'",
  ];
  let pos = -1;
  for (let i = 0; i < markers.length; i++) {
    const at = s.indexOf(markers[i]);
    if (at >= 0 && (pos < 0 || at < pos)) pos = at;
  }
  if (pos < 0) return s;
  return s.slice(pos, pos + 24000);
}

function attrValue(tag, name) {
  const re = new RegExp('\\b' + name + '\\s*=\\s*(["\'])([\\s\\S]*?)\\1', 'i');
  const m = re.exec(tag || '');
  return m ? decodeEntities(m[2]) : '';
}

function parseVods(html) {
  const out = [];
  const region = listRegion(html);
  const liRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
  let m;
  while ((m = liRe.exec(region)) !== null) {
    const li = m[1];
    const linkRe = /<a\b[^>]*href=["']([^"']*\/movie\/(\d+)\.html[^"']*)["'][^>]*>/gi;
    let lm = linkRe.exec(li);
    if (!lm) continue;
    const id = lm[2];
    let href = decodeEntities(lm[1]);
    const hrefMatch = href.match(/^(https?:\/\/[^\/]+)?(\/.*)$/);
    if (hrefMatch) href = hrefMatch[2];

    let name = '';
    const h3 = /<h3\b[^>]*class=["'][^"']*dytit[^"']*["'][^>]*>([\s\S]*?)<\/h3>/i.exec(li);
    if (h3) name = stripTags(h3[1]);
    if (!name) {
      const img = /<img\b[^>]*>/i.exec(li);
      if (img) name = decodeEntities(attrValue(img[0], 'alt'));
    }
    if (!name) name = '未命名影片';

    let pic = '';
    const imgTag = /<img\b[^>]*>/i.exec(li);
    if (imgTag) {
      pic = attrValue(imgTag[0], 'data-original');
      if (!pic) {
        const src = attrValue(imgTag[0], 'src');
        if (src && src.indexOf('blank.gif') < 0 && src.indexOf('/assets/img/') < 0) pic = src;
      }
    }
    if (pic) pic = encodeHttpUrl(resolveUrl(activeHost + '/', pic));

    let remark = '';
    const jidi = /<div\b[^>]*class=["'][^"']*jidi[^"']*["'][^>]*>\s*<span[^>]*>([\s\S]*?)<\/span>/i.exec(li);
    if (jidi) remark = stripTags(jidi[1]);
    if (!remark) {
      const rating = /<span\b[^>]*class=["'][^"']*rating[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(li);
      if (rating) remark = stripTags(rating[1]);
    }

    let typeName = '';
    const furk = /<span\b[^>]*class=["'][^"']*furk[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(li);
    if (furk) typeName = stripTags(furk[1]);

    let actor = '';
    const inzhuy = /<p\b[^>]*class=["'][^"']*inzhuy[^"']*["'][^>]*>([\s\S]*?)<\/p>/i.exec(li);
    if (inzhuy) actor = stripTags(inzhuy[1]).replace(/^主演[：:]\s*/, '');

    out.push({
      vod_id: id,
      vod_name: name,
      vod_pic: pic,
      vod_remarks: remark,
      vod_type_name: typeName,
      vod_actor: actor,
      _href: href,
    });
  }

  const clean = [];
  const seen = {};
  for (let i = 0; i < out.length; i++) {
    const item = out[i];
    if (!item.vod_name) continue;
    if (seen[item.vod_id]) {
      const old = clean[seen[item.vod_id] - 1];
      if (!old.vod_pic && item.vod_pic) old.vod_pic = item.vod_pic;
      if (!old.vod_remarks && item.vod_remarks) old.vod_remarks = item.vod_remarks;
      continue;
    }
    seen[item.vod_id] = clean.length + 1;
    clean.push(item);
  }
  return clean;
}

function parsePagination(html, page) {
  const s = String(html || '');
  const navMatch = /<div\b[^>]*class=["'][^"']*pagenavi_txt[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(s);
  const nav = navMatch ? navMatch[1] : '';
  let maxPage = 0;
  let hasNext = false;
  if (nav) {
    const re = /\/page\/(\d+)(?:\/)?|[?&]p=(\d+)/gi;
    let m;
    while ((m = re.exec(nav)) !== null) {
      const n = parseInt(m[1] || m[2], 10);
      if (n > maxPage) maxPage = n;
    }
    const nextRe = new RegExp('(?:/page/' + (page + 1) + '/?\\b|[?&]p=' + (page + 1) + '(?:\\D|$))', 'i');
    hasNext = nextRe.test(nav);
  }
  const pageCount = maxPage > 0 ? maxPage : page;
  return { pageCount: pageCount, hasNext: hasNext, nav: nav };
}

/* ------------------------------ 详情解析 ------------------------------ */

function metaContent(html, property) {
  const re = new RegExp('<meta\\b[^>]*(?:property|name)=["\']' + property + '["\'][^>]*content=["\']([^"\']*)["\'][^>]*>', 'i');
  const m = re.exec(html || '');
  if (m) return decodeEntities(m[1]);
  const re2 = new RegExp('<meta\\b[^>]*content=["\']([^"\']*)["\'][^>]*(?:property|name)=["\']' + property + '["\'][^>]*>', 'i');
  const m2 = re2.exec(html || '');
  return m2 ? decodeEntities(m2[1]) : '';
}

function detailListValue(html, label) {
  const re = new RegExp('<li\\b[^>]*>' + label + '[：:]\\s*([\\s\\S]*?)<\\/li>', 'i');
  const m = re.exec(html || '');
  return m ? stripTags(m[1]) : '';
}

function parseEpisodes(section) {
  const eps = [];
  const seen = {};
  const re = /<a\b[^>]*href=["']([^"']*\/v_play\/[^"']+\.html)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(section || '')) !== null) {
    let href = decodeEntities(m[1]);
    const hostMatch = href.match(/^https?:\/\/[^\/]+(\/.*)$/);
    if (hostMatch) href = hostMatch[1];
    if (seen[href]) continue;
    seen[href] = true;
    let name = stripTags(m[2]).replace(/\$/g, '').trim();
    if (!name) name = eps.length + 1 === 1 ? '正片' : '第' + (eps.length + 1) + '集';
    eps.push({ name: name, href: href });
  }
  return eps;
}

function parseDetail(html, id) {
  const vod = {
    vod_id: String(id || ''),
    vod_name: '',
    vod_pic: '',
    vod_remarks: '',
    vod_year: '',
    vod_area: '',
    vod_type_name: '',
    vod_actor: '',
    vod_director: '',
    vod_content: '',
    vod_play_from: '',
    vod_play_url: '',
  };

  vod.vod_name = stripTags(metaContent(html, 'og:title'));
  if (!vod.vod_name) {
    const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html || '');
    if (h1) vod.vod_name = stripTags(h1[1]);
  }

  vod.vod_pic = encodeHttpUrl(resolveUrl(activeHost + '/', metaContent(html, 'og:image')));
  if (!vod.vod_pic) {
    const img = /<div\b[^>]*class=["'][^"']*dyimg[^"']*["'][^>]*>[\s\S]{0,500}?<img\b[^>]*src=["']([^"']+)["']/i.exec(html || '');
    if (img) vod.vod_pic = encodeHttpUrl(resolveUrl(activeHost + '/', decodeEntities(img[1])));
  }

  vod.vod_type_name = detailListValue(html, '类型');
  vod.vod_area = detailListValue(html, '地区');
  vod.vod_year = detailListValue(html, '年份');
  vod.vod_director = detailListValue(html, '导演');
  vod.vod_actor = detailListValue(html, '主演');
  if (!vod.vod_actor) vod.vod_actor = detailListValue(html, '编剧');

  const desc = metaContent(html, 'description');
  if (desc) {
    vod.vod_content = stripTags(desc);
  } else {
    const ctx = /<div\b[^>]*class=["'][^"']*yp_context[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(html || '');
    if (ctx) vod.vod_content = stripTags(ctx[1]);
  }

  const boxes = [];
  const boxRe = /<div\b[^>]*class=["'][^"']*mi_paly_box[^"']*["'][^>]*>/gi;
  let bm;
  while ((bm = boxRe.exec(html || '')) !== null) boxes.push(bm.index);
  const froms = [];
  const urls = [];
  for (let i = 0; i < boxes.length; i++) {
    const start = boxes[i];
    const end = i + 1 < boxes.length ? boxes[i + 1] : (html || '').length;
    const section = html.slice(start, end);
    const eps = parseEpisodes(section);
    if (!eps.length) continue;
    froms.push('在线播放');
    urls.push(eps.map(function (ep) { return ep.name + '$' + ep.href; }).join('#'));
  }
  if (!urls.length) {
    const eps = parseEpisodes(html);
    if (eps.length) {
      froms.push('在线播放');
      urls.push(eps.map(function (ep) { return ep.name + '$' + ep.href; }).join('#'));
    }
  }

  vod.vod_play_from = froms.join('$$$');
  vod.vod_play_url = urls.join('$$$');
  vod.vod_remarks = urls.length ? '共' + parseEpisodes(html).length + '集' : '暂无剧集';
  if (!vod.vod_name) vod.vod_name = '未知影片';
  return vod;
}

/* ------------------------------ 播放解析 ------------------------------ */

function queryParam(url, key) {
  const s = String(url || '');
  const qAt = s.indexOf('?');
  if (qAt < 0) return '';
  const query = s.slice(qAt + 1).split('#')[0];
  const parts = query.split('&');
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const at = p.indexOf('=');
    const name = at < 0 ? p : p.slice(0, at);
    if (decodeEntities(name) === key) {
      const raw = at < 0 ? '' : p.slice(at + 1);
      try {
        return decodeURIComponent(decodeEntities(raw));
      } catch (e) {
        return decodeEntities(raw);
      }
    }
  }
  return '';
}

function findPlayerIframe(html) {
  const re = /<iframe\b[^>]*src=["']([^"']+)["'][^>]*>/gi;
  let m;
  let fallback = '';
  while ((m = re.exec(html || '')) !== null) {
    const src = decodeEntities(m[1]);
    if (!fallback) fallback = src;
    if (src.indexOf('/player/') >= 0 || src.indexOf('py.php') >= 0 || src.indexOf('viframe') >= 0) return src;
  }
  return fallback;
}

function parsePlayerMedia(html) {
  const s = String(html || '');
  let url = '';
  let type = '';
  let m = /const\s+mysvg\s*=\s*(['"])([\s\S]*?)\1/i.exec(s);
  if (m) url = decodeEntities(m[2]);
  if (!url) {
    m = /art\.url\s*=\s*(['"])([\s\S]*?)\1/i.exec(s);
    if (m) url = decodeEntities(m[2]);
  }
  if (!url) {
    m = /url\s*:\s*(['"])([\s\S]*?)\1/i.exec(s);
    if (m) url = decodeEntities(m[2]);
  }
  m = /art\.type\s*=\s*(['"])([^'"]+)\1/i.exec(s);
  if (m) type = decodeEntities(m[2]).toLowerCase();
  return { url: url, type: type };
}

function playResult(url, typeHint, msg) {
  if (!url) {
    return JSON.stringify({ parse: 0, url: '', msg: msg || '解析失败，请稍后重试' });
  }
  const out = {
    parse: 0,
    url: encodeHttpUrl(url),
    header: videoHeader(),
    format: guessFormat(url, typeHint),
  };
  if (!out.format) out.format = MIME_MP4;
  return JSON.stringify(out);
}

/* ------------------------------ 六个路由 ------------------------------ */

function init(cfg) {
  try {
    if (cfg && cfg.skey) {
      for (const k in pageCache) {
        if (Object.prototype.hasOwnProperty.call(pageCache, k)) delete pageCache[k];
      }
    }
  } catch (e) {
    // 忽略
  }
  console.log('[' + SITE_NAME + '] v' + VERSION + ' init');
  return true;
}

async function home() {
  // 主站首页当前会间歇性触发 SafeLine WAF；分类表内置，避免首页白屏。
  return JSON.stringify({ class: CLASSES, filters: {} });
}

async function homeVod() {
  return JSON.stringify({ list: [] });
}

function resolveTid(tid) {
  const raw = String(tid == null ? '' : tid).trim();
  for (let i = 0; i < CLASSES.length; i++) {
    if (CLASSES[i].type_id === raw) return CLASSES[i].type_id;
  }
  const compact = raw.replace(/[\s　]/g, '');
  for (let i = 0; i < CLASSES.length; i++) {
    if (CLASSES[i].type_name.replace(/[\s　]/g, '') === compact) return CLASSES[i].type_id;
  }
  const n = parseInt(raw, 10);
  if (Number.isFinite(n) && n >= 1 && n <= CLASSES.length) return CLASSES[n - 1].type_id;
  let value = raw;
  try {
    value = decodeURIComponent(value);
  } catch (e) {
    // 保留原值
  }
  value = value.replace(/^\/+/, '');
  return value || 'movie_bt';
}

async function category(tid, pg) {
  const page = pageOf(pg);
  const type = resolveTid(tid);
  try {
    const base = type.charAt(0) === '/' ? type : '/' + type;
    const clean = base.replace(/\/+$/, '');
    const path = page > 1 ? clean + '/page/' + page + '/' : clean + '/';
    const html = await getPage(path);
    if (!html) {
      return JSON.stringify({
        page: page,
        pagecount: Math.max(1, page),
        limit: 20,
        total: 0,
        list: [diagnosticCard('分类页请求失败或被 WAF 拦截，请稍后重试。')],
      });
    }

    const items = parseVods(html);
    const pagination = parsePagination(html, page);
    let pageCount = pagination.pageCount;
    if (!pagination.hasNext && pagination.nav && pageCount <= page) pageCount = page;
    if (page > pageCount && items.length === 0) pageCount = page;
    const limit = items.length || 20;
    const total = pageCount > 0 ? pageCount * limit : items.length;
    markVersion(items);
    return JSON.stringify({
      page: page,
      pagecount: Math.max(1, pageCount),
      limit: limit,
      total: total,
      list: items,
    });
  } catch (e) {
    return JSON.stringify({
      page: page,
      pagecount: Math.max(1, page),
      limit: 20,
      total: 0,
      list: [diagnosticCard('分类解析异常：' + String(e || ''))],
    });
  }
}

async function detail(id) {
  try {
    let raw = id;
    if (Array.isArray(raw)) raw = raw.length ? raw[0] : '';
    raw = String(raw == null ? '' : raw).trim();
    const idMatch = raw.match(/(\d+)/);
    const movieId = idMatch ? idMatch[1] : raw.replace(/[^A-Za-z0-9_-]/g, '');
    if (!movieId) return JSON.stringify({ list: [] });
    const html = await getPage('/movie/' + movieId + '.html');
    if (!html) {
      return JSON.stringify({ list: [diagnosticCard('详情页请求失败或被 WAF 拦截，请稍后重试。')] });
    }
    const vod = parseDetail(html, movieId);
    return JSON.stringify({ list: [vod] });
  } catch (e) {
    return JSON.stringify({ list: [diagnosticCard('详情解析异常：' + String(e || ''))] });
  }
}

async function play(flag, id) {
  try {
    let raw = id;
    if (Array.isArray(raw)) raw = raw.length ? raw[0] : '';
    raw = String(raw == null ? '' : raw).trim();
    if (!raw) return playResult('', '', '缺少播放地址');

    let path = raw;
    if (/^https?:\/\//i.test(raw)) path = pathWithQuery(raw);
    else if (raw.indexOf('/v_play/') !== 0) path = '/v_play/' + raw.replace(/^\/+/, '');

    const html = await getPage(path);
    if (!html) return playResult('', '', '播放页请求失败或被 WAF 拦截');

    const iframe = findPlayerIframe(html);
    if (!iframe) return playResult('', '', '未找到播放器 iframe');

    const inner = queryParam(iframe, 'url');
    if (inner && /^https?:\/\//i.test(inner) && guessFormat(inner)) {
      return playResult(inner, guessFormat(inner), '');
    }

    const playerHeaders = {
      'User-Agent': UA,
      Referer: originOf(activeHost),
      Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9',
    };
    const playerResp = await requestText(encodeHttpUrl(iframe), playerHeaders, TIMEOUT);
    if (!playerResp.html) return playResult('', '', '播放器换流请求失败');

    const media = parsePlayerMedia(playerResp.html);
    if (!media.url) return playResult('', '', '播放器未返回媒体地址');
    return playResult(media.url, media.type, '');
  } catch (e) {
    return playResult('', '', '播放解析异常：' + String(e || ''));
  }
}

async function search(wd, quick, pg) {
  const page = pageOf(pg);
  const keyword = String(wd == null ? '' : wd).trim();
  if (!keyword) {
    return JSON.stringify({ page: page, pagecount: 1, limit: 20, total: 0, list: [] });
  }

  try {
    const query = encodeURIComponent(keyword);
    const path = '/nimasile?q=' + query + '&f=_all&p=' + page;
    const html = await getPage(path);
    if (!html) {
      return JSON.stringify({
        page: page,
        pagecount: Math.max(1, page),
        limit: 20,
        total: 0,
        list: [diagnosticCard('搜索请求失败或被 WAF 拦截，请稍后重试。')],
      });
    }

    const items = parseVods(html);
    const pagination = parsePagination(html, page);
    let pageCount = pagination.pageCount;
    if (!pagination.hasNext && !items.length && page > 1) pageCount = page - 1;
    const limit = items.length || 20;
    const total = pageCount * limit;
    markVersion(items);
    return JSON.stringify({
      page: page,
      pagecount: Math.max(1, pageCount),
      limit: limit,
      total: total,
      list: items,
    });
  } catch (e) {
    return JSON.stringify({
      page: page,
      pagecount: Math.max(1, page),
      limit: 20,
      total: 0,
      list: [diagnosticCard('搜索解析异常：' + String(e || ''))],
    });
  }
}

/* ------------------------------ 导出 ------------------------------ */

export function __jsEvalReturn() {
  return { init, home, homeVod, category, detail, play, search };
}
