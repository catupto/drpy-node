// 热播APP -> App 端 cat 源
// 接口: http://v.rbotv.cn  (POST 表单, sign=md5(key+timestamp))
// 契约: 每个路由返回 JSON 字符串
// 版本: 1.0.4 (原生桥接 + 纯 JS MD5 双保险，表单 body 直发)
var HOST = 'http://v.rbotv.cn';
var UA = 'okhttp-okgo/jeasonlzy';
var SIGN_KEY = '7gp0bnd2sr85ydii2j32pcypscoc4w6c7g5spl';

/* ---------------- base64（纯 JS，无 atob/btoa） ---------------- */
var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function b64enc(str) {
  var s = unescape(encodeURIComponent(String(str == null ? '' : str)));
  var out = '', i = 0;
  while (i < s.length) {
    var c1 = s.charCodeAt(i++), c2 = s.charCodeAt(i++), c3 = s.charCodeAt(i++);
    var e1 = c1 >> 2, e2 = ((c1 & 3) << 4) | (c2 >> 4);
    var e3 = isNaN(c2) ? 64 : (((c2 & 15) << 2) | (c3 >> 6));
    var e4 = isNaN(c3) ? 64 : (c3 & 63);
    out += B64.charAt(e1) + B64.charAt(e2) + (e3 === 64 ? '=' : B64.charAt(e3)) + (e4 === 64 ? '=' : B64.charAt(e4));
  }
  return out;
}
function b64dec(str) {
  var s = String(str == null ? '' : str).replace(/[^A-Za-z0-9+/=]/g, '');
  var out = '', i = 0, buf = 0, bits = 0;
  while (i < s.length) {
    var ch = s.charAt(i++);
    if (ch === '=') break;
    var v = B64.indexOf(ch);
    if (v < 0) continue;
    buf = (buf << 6) | v; bits += 6;
    if (bits >= 8) { bits -= 8; out += String.fromCharCode((buf >> bits) & 0xff); }
  }
  try { return decodeURIComponent(escape(out)); } catch (e) { return out; }
}

/* ---------------- 工具 ---------------- */
function nowTs() { return String(Math.floor(Date.now() / 1000)); }
/* 纯 JS MD5：宿主 md5/md5X 桥接缺失时仍能正确签名，避免整源空白。 */
function md5Fallback(text) {
  var bytes = unescape(encodeURIComponent(String(text == null ? '' : text)));
  var offset = 0, i, wordCount = Math.ceil((bytes.length + 9) / 64) * 16;
  var words = new Array(wordCount);
  for (i = 0; i < wordCount; i++) words[i] = 0;
  for (i = 0; i < bytes.length; i++) words[i >> 2] |= (bytes.charCodeAt(i) << ((i % 4) * 8));
  words[bytes.length >> 2] |= (0x80 << ((bytes.length % 4) * 8));
  words[wordCount - 2] = bytes.length * 8;
  words[wordCount - 1] = Math.floor(bytes.length * 8 / 4294967296);
  var K = [
    0xd76aa478,0xe8c7b756,0x242070db,0xc1bdceee,0xf57c0faf,0x4787c62a,0xa8304613,0xfd469501,
    0x698098d8,0x8b44f7af,0xffff5bb1,0x895cd7be,0x6b901122,0xfd987193,0xa679438e,0x49b40821,
    0xf61e2562,0xc040b340,0x265e5a51,0xe9b6c7aa,0xd62f105d,0x02441453,0xd8a1e681,0xe7d3fbc8,
    0x21e1cde6,0xc33707d6,0xf4d50d87,0x455a14ed,0xa9e3e905,0xfcefa3f8,0x676f02d9,0x8d2a4c8a,
    0xfffa3942,0x8771f681,0x6d9d6122,0xfde5380c,0xa4beea44,0x4bdecfa9,0xf6bb4b60,0xbebfbc70,
    0x289b7ec6,0xeaa127fa,0xd4ef3085,0x04881d05,0xd9d4d039,0xe6db99e5,0x1fa27cf8,0xc4ac5665,
    0xf4292244,0x432aff97,0xab9423a7,0xfc93a039,0x655b59c3,0x8f0ccc92,0xffeff47d,0x85845dd1,
    0x6fa87e4f,0xfe2ce6e0,0xa3014314,0x4e0811a1,0xf7537e82,0xbd3af235,0x2ad7d2bb,0xeb86d391
  ];
  var S = [
    7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,
    5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,
    4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,
    6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21
  ];
  function rol(n, c) { return (n << c) | (n >>> (32 - c)); }
  function hex(n) { var h = ''; for (var j = 0; j < 4; j++) { var b = (n >>> (j * 8)) & 0xff; h += (b < 16 ? '0' : '') + b.toString(16); } return h; }
  var a0=0x67452301,b0=0xefcdab89,c0=0x98badcfe,d0=0x10325476;
  for (offset=0; offset<words.length; offset+=16) {
    var M=words.slice(offset,offset+16), A=a0,B=b0,C=c0,D=d0;
    for (i=0;i<64;i++) {
      var F,g;
      if (i<16) { F=(B&C)|((~B)&D); g=i; }
      else if (i<32) { F=(D&B)|((~D)&C); g=(5*i+1)%16; }
      else if (i<48) { F=B^C^D; g=(3*i+5)%16; }
      else { F=C^(B|(~D)); g=(7*i)%16; }
      F=(F+A+K[i]+(M[g]>>>0))>>>0;
      A=D; D=C; C=B;
      B=(B+rol(F,S[i]))>>>0;
    }
    a0=(a0+A)>>>0; b0=(b0+B)>>>0; c0=(c0+C)>>>0; d0=(d0+D)>>>0;
  }
  return hex(a0)+hex(b0)+hex(c0)+hex(d0);
}

function md5hex(text) {
  try {
    var value = String(text == null ? '' : text);
    var impl = typeof md5X === 'function' ? md5X : (typeof md5 === 'function' ? md5 : null);
    if (impl) {
      var raw = impl(value);
      var r = String(raw == null ? '' : raw).toLowerCase();
      if (r.length === 32) return r;
    }
    if (typeof CryptoJS !== 'undefined' && CryptoJS && CryptoJS.MD5) {
      var cryptoR = String(CryptoJS.MD5(value)).toLowerCase();
      if (cryptoR.length === 32) return cryptoR;
    }
  } catch (e) { }
  try { return md5Fallback(value); } catch (e2) { return ''; }
}
function stripTags(html) {
  return String(html == null ? '' : html)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&/g, '&').replace(/</g, '<').replace(/>/g, '>')
    .replace(/\s+/g, ' ').trim();
}
function pick(v, alt) { return (v === undefined || v === null || v === '') ? (alt === undefined ? '' : alt) : v; }

async function post(path, fields) {
  try {
    var ts = nowTs();
    var data = {};
    for (var k in fields) if (Object.prototype.hasOwnProperty.call(fields, k)) data[k] = fields[k];
    data['sign'] = md5hex(SIGN_KEY + ts);
    data['timestamp'] = ts;
    // 按原始 Python 源的契约发送 multipart/form-data。为避免不同宿主对 data 对象的
    // 二次转换不一致，这里直接构造 body，并显式传入带 boundary 的 Content-Type。
    var boundary = '----TVBoxOSFormBoundary' + Math.random().toString(16).slice(2) + Date.now().toString(16);
    var parts = [];
    for (var key in data) if (Object.prototype.hasOwnProperty.call(data, key)) {
      var safeKey = String(key).replace(/"/g, '%22').replace(/[\r\n]/g, '');
      parts.push('--' + boundary + '\r\n');
      parts.push('Content-Disposition: form-data; name="' + safeKey + '"\r\n\r\n');
      parts.push(String(data[key] == null ? '' : data[key]));
      parts.push('\r\n');
    }
    parts.push('--' + boundary + '--\r\n');
    var r = await req(HOST + path, {
      method: 'post',
      headers: {
        'User-Agent': UA,
        'Accept-Language': 'zh-CN,zh;q=0.8',
        'Content-Type': 'multipart/form-data; boundary=' + boundary
      },
      body: parts.join(''),
      timeout: 20000
    });
    if (!r || !r.content) {
      console.error('[热播APP] empty response path=' + path + ' code=' + (r && r.code));
      return null;
    }
    if (r.code !== undefined && r.code !== null && Number(r.code) < 200) {
      console.error('[热播APP] http error path=' + path + ' code=' + r.code + ' body=' + String(r.content).slice(0, 200));
      return null;
    }
    return JSON.parse(r.content);
  } catch (e) {
    console.error('[热播APP] request error path=' + path + ' error=' + (e && e.message ? e.message : e));
    return null;
  }
}

function getv(list) {
  var out = [];
  if (!list || !list.length) return out;
  for (var i = 0; i < list.length; i++) {
    var it = list[i] || {};
    if (it.vod_id && String(it.vod_id) !== '0') {
      out.push({
        vod_id: String(it.vod_id),
        vod_name: pick(it.vod_name, ''),
        vod_pic: pick(it.vod_pic, it.vod_pic_thumb),
        vod_year: pick(it.tag, ''),
        vod_remarks: pick(it.vod_remarks, '')
      });
    }
  }
  return out;
}

/* ---------------- 路由 ---------------- */
function init(extend) {
  console.log('[热播APP] v1.0.4 init');
  return '';
}

async function home(filter) {
  var d = await post('/v3/type/top_type', { '': '' });
  var cls = [], flt = {};
  if (d && d.data && d.data.list) {
    var list = d.data.list;
    for (var i = 0; i < list.length; i++) {
      var k = list[i] || {};
      cls.push({ type_id: String(k.type_id), type_name: pick(k.type_name, '') });
      var fts = [];
      for (var key in k) {
        if (!Object.prototype.hasOwnProperty.call(k, key)) continue;
        var v = k[key];
        if (v && v.length > 2) {
          var vals = [];
          for (var j = 0; j < v.length; j++) if (v[j] && v[j] !== '全部') vals.push({ n: v[j], v: v[j] });
          if (vals.length) fts.push({ name: key, key: key, value: vals });
        }
      }
      if (fts.length) flt[String(k.type_id)] = fts;
    }
  }
  return JSON.stringify({ class: cls, filters: flt });
}

async function homeVod() {
  var d = await post('/v3/type/tj_vod', { '': '' });
  var list = [];
  if (d && d.data) list = getv((d.data.cai || []).concat(d.data.loop || []));
  return JSON.stringify({ list: list });
}

async function category(tid, pg, filter, extend) {
  var page = String(pg || 1);
  var fields = { type_id: String(tid), limit: '12', page: page };
  if (extend) {
    for (var k in extend) {
      if (!Object.prototype.hasOwnProperty.call(extend, k)) continue;
      var key = (k === 'extend') ? 'class' : k;
      if (extend[k] !== undefined && extend[k] !== null && extend[k] !== '') fields[key] = String(extend[k]);
    }
  }
  var d = await post('/v3/home/type_search', fields);
  var list = (d && d.data && d.data.list) ? getv(d.data.list) : [];
  return JSON.stringify({ page: parseInt(page, 10) || 1, pagecount: 9999, limit: 90, total: 999999, list: list });
}

async function detail(id) {
  var vid = Array.isArray(id) ? (id[0] || '') : String(id == null ? '' : id);
  var d = await post('/v3/home/vod_details', { vod_id: vid });
  if (!d || !d.data) return JSON.stringify({ list: [] });
  var v = d.data;
  var names = [], urls = [];
  var pl = v.vod_play_list || [];
  for (var o = 0; o < pl.length; o++) {
    var line = pl[o] || {};
    names.push('线路' + (o + 1) + '(' + pick(line.flag, '') + ')');
    var eps = [], us = line.urls || [];
    for (var j = 0; j < us.length; j++) {
      var e = us[j] || {};
      var payload = { url: pick(e.url, ''), p: line.parse_urls, r: pick(line.referer, ''), u: pick(line.ua, '') };
      eps.push(pick(e.name, '第' + (j + 1) + '集') + '$' + b64enc(JSON.stringify(payload)));
    }
    urls.push(eps.join('#'));
  }
  var vod = {
    vod_id: String(v.vod_id || vid),
    vod_name: pick(v.vod_name, ''),
    vod_pic: pick(v.vod_pic, ''),
    vod_year: pick(v.vod_year, ''),
    vod_area: pick(v.vod_area, ''),
    vod_remarks: pick(v.vod_remarks, ''),
    vod_actor: pick(v.vod_actor, ''),
    vod_director: pick(v.vod_director, ''),
    vod_content: stripTags(pick(v.vod_content, '无')),
    vod_play_from: names.join('$$$'),
    vod_play_url: urls.join('$$$')
  };
  return JSON.stringify({ list: [vod] });
}

/* ---------------- 直链媒体判定 ----------------
   不少 CDN 直链没有扩展名（如 bytetos 的 .../ogrChXBSyf...），只认 .m3u8
   会把直链 MP4 误判成「播放器页」，App 收到 parse=1 后改用 WebView 嗅探：
   WebView 把 MP4 当媒体文档解码，音频从 WebView 扬声器出来（有声），
   但嗅探页里的 video 元素不在可视区域（无画面），ExoPlayer 也从未接管。
   因此这里同时看扩展名与解析接口返回的 type，命中即直链播放。 */
var MEDIA_EXT_RE = /\.(m3u8|mp4|m4v|mkv|flv|ts|m4s|webm|mov|avi|3gp|mpeg|mpg|ogg|ogv|wav|m4a|aac)(?:$|[?#])/i;
var MEDIA_TYPE_RE = /^(hls|m3u8|mp4|ts|flv|mkv|webm|media|video|movie|dash|mpd)$/i;

/* 只有扩展名能确定 MIME 时才给 format，避免给错类型把播放器带偏 */
function mediaFormatOf(url) {
  var u = String(url || '');
  if (/\.m3u8(?:$|[?#])/i.test(u)) return 'application/vnd.apple.mpegurl';
  if (/\.mp4(?:$|[?#])/i.test(u)) return 'video/mp4';
  if (/\.webm(?:$|[?#])/i.test(u)) return 'video/webm';
  if (/\.ts(?:$|[?#])/i.test(u)) return 'video/mp2t';
  if (/\.flv(?:$|[?#])/i.test(u)) return 'video/x-flv';
  return '';
}

function isDirectMedia(url, apiType) {
  if (MEDIA_EXT_RE.test(String(url || ''))) return true;
  var t = String(apiType == null ? '' : apiType).trim();
  if (t && MEDIA_TYPE_RE.test(t)) return true;
  return false;
}

async function play(flag, id, vipFlags) {
  var payload;
  try { payload = JSON.parse(b64dec(id)); } catch (e) { payload = null; }
  if (!payload || !payload.url) return JSON.stringify({ parse: 0, url: '', header: {} });
  var header = {};
  if (payload.r) header['Referer'] = payload.r;
  if (payload.u) header['User-Agent'] = payload.u;
  var parsers = payload.p;
  if (parsers && parsers.length) {
    for (var i = 0; i < parsers.length; i++) {
      try {
        var pu = String(parsers[i]) + String(payload.url);
        var r = await req(pu, { method: 'get', headers: header, timeout: 20000 });
        if (r && r.content) {
          var j = JSON.parse(r.content);
          var real = j.url || (j.data && j.data.url);
          if (real) {
            var apiType = j.type || (j.data && j.data.type) || '';
            // 直链媒体（m3u8/mp4/...，含无扩展名的 CDN 直链）直接播放，不走嗅探
            var direct = isDirectMedia(real, apiType);
            return JSON.stringify({ parse: direct ? 0 : 1, url: String(real), header: header, format: direct ? mediaFormatOf(real) : '' });
          }
        }
      } catch (e) { }
    }
  }
  return JSON.stringify({ parse: 0, url: String(payload.url), header: header, format: mediaFormatOf(payload.url) });
}

async function search(key, quick, pg) {
  var page = String(pg || 1);
  var d = await post('/v3/home/search', { limit: '12', page: page, keyword: String(key == null ? '' : key) });
  var list = (d && d.data && d.data.list) ? getv(d.data.list) : [];
  return JSON.stringify({ list: list, page: parseInt(page, 10) || 1 });
}

export function __jsEvalReturn() {
  return { init: init, home: home, homeVod: homeVod, category: category, detail: detail, play: play, search: search };
}
