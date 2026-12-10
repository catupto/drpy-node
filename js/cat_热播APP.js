// 热播APP -> App 端 cat 源
// 接口: http://v.rbotv.cn  (POST 表单, sign=md5(key+timestamp))
// 契约: 每个路由返回 JSON 字符串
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
function md5hex(text) {
  try {
    var r = md5X(String(text == null ? '' : text));
    r = String(r == null ? '' : r).toLowerCase();
    if (r.length === 32) return r;
  } catch (e) { }
  return '';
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
    var r = await req(HOST + path, {
      method: 'post',
      headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.8' },
      data: data,
      postType: 'form',
      timeout: 20000
    });
    if (!r || !r.content) return null;
    return JSON.parse(r.content);
  } catch (e) { return null; }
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
function init(extend) { return ''; }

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
            var isM3u8 = /\.m3u8/i.test(real);
            // 不是直链 m3u8（多半是播放器页）时交给嗅探解析
            return JSON.stringify({ parse: isM3u8 ? 0 : 1, url: String(real), header: header, format: isM3u8 ? 'application/vnd.apple.mpegurl' : '' });
          }
        }
      } catch (e) { }
    }
  }
  return JSON.stringify({ parse: 0, url: String(payload.url), header: header, format: /\.m3u8/i.test(payload.url) ? 'application/vnd.apple.mpegurl' : '' });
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
