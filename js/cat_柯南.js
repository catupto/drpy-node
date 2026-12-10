/*
 * App 端 cat 源（QuickJS 契约）——柯南影视 (www.knvod.com)
 *
 * 由 /home/spider/py/柯南.py 转换，并按站点现状重写（2026-12-02）
 *
 * 站点实况（2026-12-02 实测，重写依据）：
 *  1) Cloudflare cookie 挑战：首次请求 403 + 下发 set-cookie + JS 跳回同地址；
 *     带 cookie 重试即 200。源内自建 cookie jar 处理，源外（curl/浏览器）同样要带。
 *  2) /index.php/api/vod 已关闭（{"code":0,"msg":"接口已关闭"}）→ 列表/详情/搜索全走 HTML。
 *  3) 模板为苹果CMS v10 家族 ds3 皮肤：卡片 .public-list-box，详情剧集 .anthology-list-play。
 *  4) 分类 URL /vshow/{type}-{area}-{by}-{class}-{lang}-…-{page}-…-{year}.html
 *     字段位：1=地区 2=排序(time/hits/score) 3=类型 4=语言 8=页码 11=年份。
 *     分类实际编号：1=电影 2=连续剧 3=动漫 4=综艺（原 py 版把 3/4 写反了）。
 *  5) 详情 /vdetail/{id}.html；剧集 /vplay/{vid}-{sid}-{nid}.html（站点倒序，源内升序）。
 *  6) 播放页 var player_aaaa.url 是 base64(zlib(...))，本地解不开（站点自己也外包）；
 *     走同款解析服务 ppy.php → kk.php，kk.php 校验 key=sha256(整点秒+"knvod")，
 *     App 无 sha256 原生，源内自带纯 JS SHA-256。
 *  7) 解析服务会同时给出 vip/url 两个后端，可能一死一活（实测 ksCDN 分片恒 404），
 *     源内用 HEAD 探活，自动选活链；都死才回落到第一个。
 *
 * 契约：六路由返回 JSON 字符串；无 URL/fetch/TextEncoder 等 Web API；
 *       play 带 format，播放头只给 User-Agent（不带 Referer，部分 CDN 判盗链）。
 */

const SITE = {
  name: '柯南影视',
  host: 'https://www.knvod.com',
  parseHost: 'https://xn--ewr.211997.xyz',
  classes: [
    { type_id: '1', type_name: '电影' },
    { type_id: '2', type_name: '连续剧' },
    { type_id: '3', type_name: '动漫' },
    { type_id: '4', type_name: '综艺' }
  ]
};

const UA = 'Mozilla/5.0 (Linux; Android 12; SM-G977N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const TIMEOUT = 25000;
const CACHE_MS = 300000;
const MIME_HLS = 'application/vnd.apple.mpegurl';

/* 筛选项：与站点 /vshow 页面上的筛选项一一对应（2026-12-02 实测） */
const OPT_BY = [['time', '最新'], ['hits', '最热'], ['score', '评分']];
const OPT_AREA = ['内地', '港台', '美国', '韩国', '日本', '泰国', '印度', '法国', '英国'];
const OPT_LANG = ['国语', '粤语', '韩语', '日语', '英语', '泰语'];
const OPT_YEAR = ['2026', '2025', '2024', '2023', '2022', '2021', '2020', '2019', '2018', '2017', '2016', '2015', '2014', '2013', '2012', '2011', '2010'];
const OPT_TYPE = {
  '1': ['喜剧', '爱情', '恐怖', '动作', '科幻', '剧情', '战争', '警匪', '犯罪', '动画', '奇幻', '武侠', '冒险'],
  '2': ['爱情', '言情', '都市', '家庭', '战争', '喜剧', '古装', '武侠', '偶像', '历史', '悬疑', '科幻', '冒险', '惊悚', '犯罪', '运动', '恐怖', '剧情', '奇幻', '纪录片', '灾难', '动作'],
  '3': ['情感', '科幻', '热血', '推理', '搞笑', '冒险', '萝莉', '校园', '动作', '机战', '运动', '战争', '少年', '少女', '社会', '原创', '亲子'],
  '4': ['真人秀', '音乐', '喜剧', '脱口秀', '文化', '美食']
};

/* ---------------- Cloudflare cookie 挑战 ---------------- */

const cookieJar = {};

function cookieHeader() {
  const parts = [];
  for (const k in cookieJar) if (Object.prototype.hasOwnProperty.call(cookieJar, k)) parts.push(k + '=' + cookieJar[k]);
  return parts.join('; ');
}

function saveCookies(headers) {
  if (!headers) return;
  let raw = headers['set-cookie'] || headers['Set-Cookie'] || headers['set-cookie'];
  if (!raw) return;
  if (!Array.isArray(raw)) raw = [raw];
  for (let i = 0; i < raw.length; i++) {
    const kv = String(raw[i]).split(';')[0];
    const p = kv.indexOf('=');
    if (p > 0) cookieJar[kv.slice(0, p).trim()] = kv.slice(p + 1).trim();
  }
}

/* ---------------- 请求层 ---------------- */

const pageCache = {};

/* 站点挂着 Cloudflare 限流规则（error 1015）：短时间内连发会 429，得自己放慢节奏 */
const SITE_GAP = 1600;      // 站点两次请求的最小间隔(ms)
let lastSiteReq = 0;

function sleep(ms) {
  return new Promise(resolve => {
    try {
      if (typeof setTimeout === 'function') setTimeout(resolve, ms);
      else resolve();
    } catch (e) { resolve(); }
  });
}

async function paceSite() {
  const wait = lastSiteReq + SITE_GAP - Date.now();
  if (wait > 0) await sleep(wait);
  lastSiteReq = Date.now();
}

async function callReq(url, opt) {
  opt = opt || {};
  const headers = {
    'User-Agent': UA,
    'Accept': '*/*',
    'Accept-Language': 'zh-CN,zh;q=0.9'
  };
  /* CDN 对 Referer 敏感（西瓜/ixigua 带 Referer 反而 403），探活与播放都不带 */
  if (!opt.noReferer) headers['Referer'] = SITE.host + '/';
  const ck = cookieHeader();
  if (ck) headers['Cookie'] = ck;
  if (opt.headers) for (const k in opt.headers) headers[k] = opt.headers[k];
  const options = { method: opt.method || 'GET', headers: headers, timeout: TIMEOUT };
  if (opt.data) {
    options.data = opt.data;
    options.postType = opt.postType || 'form';
    if (!headers['Content-Type']) headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
  }
  try {
    const resp = await req(url, options);
    if (resp && resp.headers) saveCookies(resp.headers);
    return resp || { code: 0, content: '', headers: {} };
  } catch (e) {
    return { code: 0, content: '', headers: {}, error: String(e) };
  }
}

/* 取页面：403=cookie 挑战（带新 cookie 立刻重试），429=限流（退避后重试） */
async function getHtml(pathOrUrl, noCache) {
  const url = /^https?:\/\//i.test(pathOrUrl)
    ? pathOrUrl
    : SITE.host + (pathOrUrl.charAt(0) === '/' ? pathOrUrl : '/' + pathOrUrl);
  const isSite = url.indexOf(SITE.host) === 0;
  if (!noCache) {
    const hit = pageCache[url];
    if (hit && Date.now() - hit.t < CACHE_MS) return hit.html;
  }
  for (let i = 0; i < 4; i++) {
    if (isSite) await paceSite();
    const resp = await callReq(url, {});
    const body = resp && typeof resp.content === 'string' ? resp.content : '';
    if (resp && resp.code === 200 && body.length > 0) {
      if (!noCache) pageCache[url] = { t: Date.now(), html: body };
      return body;
    }
    if (resp && resp.code === 429) { await sleep(3500 + i * 2000); continue; }
    if (resp && resp.code === 403) continue;   // 挑战：带新 cookie 立刻重试
    if (!resp || resp.code === 0 || resp.code >= 500) { await sleep(1200 + i * 900); continue; }  // 网络抖动/5xx
    break;
  }
  return '';
}

/* 解析服务提交：服务端按 JSON 解析请求体（Content-Type 仍按站点习惯带 charset） */
async function postParse(url, data) {
  for (let i = 0; i < 3; i++) {
    const resp = await callReq(url, {
      method: 'POST',
      headers: {
        'Referer': SITE.parseHost + '/',
        'Origin': SITE.parseHost,
        'X-Requested-With': 'XMLHttpRequest',
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'
      },
      data: data,
      postType: 'json'
    });
    const body = resp && typeof resp.content === 'string' ? resp.content : '';
    if (resp && resp.code === 200 && body.length > 0) return body;
    if (resp && resp.code === 429) { await sleep(3000 + i * 1500); continue; }
    break;
  }
  return '';
}

/* ---------------- 纯 JS 工具（无 URL 全局） ---------------- */

function absUrl(base, rel) {
  const r = String(rel == null ? '' : rel).trim();
  if (!r) return '';
  if (/^https?:\/\//i.test(r)) return r;
  if (r.indexOf('//') === 0) return 'https:' + r;
  const b = String(base == null ? '' : base).split('#')[0].split('?')[0];
  const m = b.match(/^(https?:\/\/[^\/]+)/);
  const root = m ? m[1] : '';
  if (r.charAt(0) === '/') return root + r;
  const cut = b.lastIndexOf('/');
  return (cut > 0 ? b.slice(0, cut) : b) + '/' + r;
}

function cleanText(s) {
  return String(s == null ? '' : s)
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&/g, '&')
    .replace(/"/g, '"')
    .replace(/'/g, "'")
    .replace(/</g, '<')
    .replace(/>/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function firstMatch(html, re) {
  const m = String(html || '').match(re);
  return m ? m[1] : '';
}

/* SHA-256（App 只有 md5X，没有 sha256 原生） */
const SHA_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
];

function sha256Hex(msg) {
  const s = String(msg == null ? '' : msg);
  const bytes = [];
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) { bytes.push(0xc0 | (c >> 6)); bytes.push(0x80 | (c & 63)); }
    else { bytes.push(0xe0 | (c >> 12)); bytes.push(0x80 | ((c >> 6) & 63)); bytes.push(0x80 | (c & 63)); }
  }
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  bytes.push(0, 0, 0, 0);
  bytes.push((bitLen >>> 24) & 255, (bitLen >>> 16) & 255, (bitLen >>> 8) & 255, bitLen & 255);
  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Array(64);
  const rr = (x, n) => ((x >>> n) | (x << (32 - n))) >>> 0;
  for (let b = 0; b < bytes.length; b += 64) {
    for (let i = 0; i < 16; i++) {
      const j = b + i * 4;
      w[i] = ((bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15], y = w[i - 2];
      const s0 = (rr(x, 7) ^ rr(x, 18) ^ (x >>> 3)) >>> 0;
      const s1 = (rr(y, 17) ^ rr(y, 19) ^ (y >>> 10)) >>> 0;
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b1 = h1, c1 = h2, d1 = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = (rr(e, 6) ^ rr(e, 11) ^ rr(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const t1 = (h + S1 + ch + SHA_K[i] + w[i]) >>> 0;
      const S0 = (rr(a, 2) ^ rr(a, 13) ^ rr(a, 22)) >>> 0;
      const maj = ((a & b1) ^ (a & c1) ^ (b1 & c1)) >>> 0;
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d1 + t1) >>> 0; d1 = c1; c1 = b1; b1 = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b1) >>> 0; h2 = (h2 + c1) >>> 0; h3 = (h3 + d1) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map(x => ('00000000' + (x >>> 0).toString(16)).slice(-8)).join('');
}

/* 从 `var config = {...}` / `var player_aaaa = {...}` 这类文本里取字段 */
function looseField(text, key) {
  const m = String(text || '').match(new RegExp('"' + key + '"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"'));
  if (!m) return '';
  return m[1].replace(/\\\//g, '/').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
}

/* ---------------- 解析：列表 / 搜索卡片 ---------------- */

function parseCards(html) {
  const out = [];
  const chunks = String(html || '').split('<div class="public-list-box');
  for (let i = 1; i < chunks.length; i++) {
    const c = chunks[i].slice(0, 2000);
    const id = firstMatch(c, /href="\/vdetail\/(\d+)\.html"/);
    if (!id) continue;
    let name = firstMatch(c, /class="thumb-txt[^"]*"[^>]*>\s*<a[^>]*>([^<]{1,80})</);
    if (!name) name = firstMatch(c, /class="time-title[^"]*"[^>]*>([^<]{1,80})</);
    if (!name) name = firstMatch(c, /class="public-list-exp"[^>]*title="([^"]{1,80})"/);
    if (!name) name = firstMatch(c, /alt="([^"]{1,80})封面图"/);
    const pic = firstMatch(c, /data-src="(https?:\/\/[^"]+)"/);
    const remarks = firstMatch(c, /public-list-prb[^"]*">([^<]{1,40})</);
    const subtitle = firstMatch(c, /public-list-subtitle[^"]*">([^<]{1,80})</);
    const item = {
      vod_id: id,
      vod_name: cleanText(name) || ('影片' + id),
      vod_pic: pic,
      vod_remarks: cleanText(remarks) || cleanText(subtitle)
    };
    out.push(item);
  }
  return out;
}

function parsePageInfo(html) {
  const total = parseInt(firstMatch(html, /共(\d+)条数据/) || '0', 10) || 0;
  const pagecount = parseInt(firstMatch(html, /当前\d+\/(\d+)页/) || '0', 10) || 0;
  return { total: total, pagecount: pagecount };
}

/* ---------------- 解析：详情页 ---------------- */

function pickLabel(html, label) {
  let m = String(html || '').match(new RegExp('>' + label + '[：:]</em>([\\s\\S]*?)</li>'));
  if (!m) m = String(html || '').match(new RegExp('>' + label + '\\s*[：:]\\s*</strong>([\\s\\S]*?)</div>'));
  if (!m) return '';
  return cleanText(m[1].replace(/<span class="slash">\/<\/span>/g, ',').replace(/&nbsp;/g, ','))
    .replace(/[,，]+/g, ',')
    .replace(/^[,，]|[,，]$/g, '')
    .trim();
}

function parseLines(html) {
  const names = [];
  /* 线路名在 <a class="swiper-slide"><i ...></i>&nbsp;名字[可选 <span class="badge">集数</span>] 里，
     有的片只有一集没有 badge，所以按 < 截断取名，不能等 <span */
  const reName = /<a class="swiper-slide"[^>]*><i class="fa [^"]*"><\/i>&nbsp;([^<]{1,24})/g;
  let m;
  while ((m = reName.exec(html)) !== null) names.push(cleanText(m[1]));
  const blocks = String(html || '').split('<ul class="anthology-list-play');
  const froms = [];
  const urls = [];
  for (let i = 1; i < blocks.length; i++) {
    const raw = blocks[i];
    const end = raw.indexOf('</ul>');
    const seg = end > 0 ? raw.slice(0, end) : raw;
    const eps = [];
    const reEp = /href="(\/vplay\/[\d\-]+\.html)"[^>]*>([^<]{1,30})</g;
    let e;
    while ((e = reEp.exec(seg)) !== null) eps.push(cleanText(e[2]) + '$' + e[1]);
    if (!eps.length) continue;
    eps.reverse();                       // 站点倒序 → 升序
    const name = names[i - 1] || ('线路' + (froms.length + 1));
    froms.push(cleanText(name) || ('线路' + (froms.length + 1)));
    urls.push(eps.join('#'));
  }
  return { from: froms.join('$$$'), url: urls.join('$$$') };
}

function parseDetail(html, id) {
  const name = cleanText(firstMatch(html, /<h3 class="slide-info-title[^"]*">([\s\S]*?)<\/h3>/)) ||
    cleanText(firstMatch(html, /<title>《([^》]+)》/));
  const pic = firstMatch(html, /alt="[^"]*海报图片"[^>]*data-src="([^"]+)"/) ||
    firstMatch(html, /class="detail-pic"[\s\S]{0,400}?data-src="([^"]+)"/);
  const vod = {
    vod_id: String(id || ''),
    vod_name: name || ('影片' + id),
    vod_pic: pic,
    vod_year: pickLabel(html, '年份'),
    vod_area: pickLabel(html, '地区'),
    vod_remarks: pickLabel(html, '状态') || pickLabel(html, '备注'),
    vod_actor: pickLabel(html, '主演') || pickLabel(html, '演员'),
    vod_director: pickLabel(html, '导演'),
    vod_content: pickLabel(html, '简介') || cleanText(firstMatch(html, /<meta name="description" content="([^"]+)"/))
  };
  const lines = parseLines(html);
  vod.vod_play_from = lines.from || '默认';
  vod.vod_play_url = lines.url || '';
  return vod;
}

/* ---------------- 解析：播放页 ---------------- */

function parsePlayerCfg(html) {
  const m = String(html || '').match(/var\s+player_aaaa\s*=\s*(\{[\s\S]*?\})\s*<\/script>/);
  if (!m) return null;
  const body = m[1];
  return {
    url: looseField(body, 'url'),
    from: looseField(body, 'from'),
    next: looseField(body, 'link_next')
  };
}

function firstSegment(m3u8) {
  const lines = String(m3u8 || '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t && t.charAt(0) !== '#') return t;
  }
  return '';
}

/* 探活：HEAD 优先，方法不被支持时退回 GET。
   注意 mp4 直链动辄近 1GB，mp4 一律不做整片 GET。 */
async function probeStream(url, type) {
  if (type === 'mp4') {
    const h = await callReq(url, { method: 'header', noReferer: true });
    if (h && h.code === 200) return true;
    if (h && (h.code === 404 || h.code === 410 || h.code === 451)) {
      await sleep(700);
      const h2 = await callReq(url, { method: 'header', noReferer: true });
      if (h2 && h2.code === 200) return true;
      if (h2 && (h2.code === 404 || h2.code === 410 || h2.code === 451)) return false;
    }
    return true;   // HEAD 不被支持时不做整片下载，交给播放器
  }
  let body = '';
  let code = 0;
  for (let i = 0; i < 2; i++) {
    const r = await callReq(url, { method: 'GET', noReferer: true });
    code = r && r.code;
    body = r && typeof r.content === 'string' ? r.content : '';
    if (code === 200 && body.indexOf('#EXTM3U') >= 0) break;
    if (code === 404) { await sleep(700); continue; }   // 冷节点首访 404，隔一下再试
    break;
  }
  if (code !== 200 || body.indexOf('#EXTM3U') < 0) return false;
  const seg = firstSegment(body);
  if (!seg) return body.indexOf('#EXTINF') >= 0;
  const sUrl = absUrl(url, seg);
  const sh = await callReq(sUrl, { method: 'header', noReferer: true });
  if (sh && sh.code === 200) return true;
  if (sh && (sh.code === 404 || sh.code === 410)) {
    await sleep(700);
    const sh2 = await callReq(sUrl, { method: 'header', noReferer: true });
    if (sh2 && sh2.code === 200) return true;
    if (sh2 && (sh2.code === 404 || sh2.code === 410)) return false;
  }
  const sg = await callReq(sUrl, { method: 'GET', noReferer: true });
  return !!sg && (sg.code === 200 || sg.code === 206);
}

/* ---------------- 路由 ---------------- */

function init(cfg) {
  for (const k in pageCache) if (Object.prototype.hasOwnProperty.call(pageCache, k)) delete pageCache[k];
  return true;
}

function optList(key, name, values) {
  const out = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (Array.isArray(v)) out.push({ n: v[0], v: v[1] });
    else out.push({ n: v, v: v });
  }
  return { key: key, name: name, value: out };
}

function buildFilters() {
  const out = {};
  for (let i = 0; i < SITE.classes.length; i++) {
    const tid = SITE.classes[i].type_id;
    out[tid] = [
      optList('by', '排序', OPT_BY),
      optList('class', '类型', OPT_TYPE[tid] || []),
      optList('area', '地区', OPT_AREA),
      optList('lang', '语言', OPT_LANG),
      optList('year', '年份', OPT_YEAR)
    ];
  }
  return out;
}

function home(filter) {
  return JSON.stringify({ class: SITE.classes, filters: buildFilters() });
}

function homeVod() {
  return JSON.stringify({ list: [] });
}

/* /vshow/{type}-{area}-{by}-{class}-{lang}-…-{page}-…-{year}.html */
function vshowUrl(tid, pg, ext) {
  const f = new Array(12).join('.').split('.');
  f[0] = String(tid || '1');
  if (ext) {
    if (ext.area) f[1] = String(ext.area);
    if (ext.by) f[2] = String(ext.by);
    if (ext.class) f[3] = String(ext.class);
    if (ext.lang) f[4] = String(ext.lang);
  }
  f[8] = String(pg || '1');
  if (ext && ext.year) f[11] = String(ext.year);
  return '/vshow/' + f.join('-') + '.html';
}

function hasFilter(ext) {
  if (!ext) return false;
  return !!(ext.area || ext.by || ext.class || ext.lang || ext.year);
}

async function category(tid, pg, filter, extend) {
  const page = Math.max(1, parseInt(pg || '1', 10) || 1);
  const ext = extend || {};
  try {
    let html = await getHtml(vshowUrl(tid, page, ext));
    let list = html ? parseCards(html) : [];
    if (!list.length && hasFilter(ext)) {           // 筛选条件不命中 → 自动回退
      html = await getHtml(vshowUrl(tid, page, {}));
      list = html ? parseCards(html) : [];
    }
    if (!list.length && !html) {
      return JSON.stringify({ page: page, pagecount: 1, limit: 30, total: 0, list: [] });
    }
    const info = parsePageInfo(html || '');
    return JSON.stringify({
      page: page,
      pagecount: info.pagecount || (list.length ? 999 : 1),
      limit: 30,
      total: info.total || list.length,
      list: list
    });
  } catch (e) {
    return JSON.stringify({ page: page, pagecount: 1, limit: 30, total: 0, list: [] });
  }
}

function detailId(id) {
  let raw = id;
  if (Array.isArray(raw)) raw = raw.length ? raw[0] : '';
  raw = String(raw == null ? '' : raw).trim();
  if (/^https?:\/\//i.test(raw)) {
    const m = raw.match(/\/vdetail\/(\d+)\.html/);
    return m ? m[1] : '';
  }
  const m = raw.match(/(\d+)/);
  return m ? m[1] : raw.replace(/^\/+/, '');
}

async function detail(id) {
  const vid = detailId(id);
  try {
    if (!vid) return JSON.stringify({ list: [] });
    const html = await getHtml('/vdetail/' + vid + '.html');
    if (!html) return JSON.stringify({ list: [] });
    const vod = parseDetail(html, vid);
    if (!vod.vod_play_url) return JSON.stringify({ list: [diagVod('详情页没有解析到剧集', vid)] });
    return JSON.stringify({ list: [vod] });
  } catch (e) {
    return JSON.stringify({ list: [] });
  }
}

function diagVod(reason, id) {
  return {
    vod_id: String(id || '0'),
    vod_name: SITE.name + '：暂时取不到数据',
    vod_pic: '',
    vod_remarks: '点开查看',
    vod_content: String(reason || ''),
    vod_play_from: '提示',
    vod_play_url: ''
  };
}

function playResult(url, msg, type) {
  if (!url) return JSON.stringify({ parse: 0, url: '', msg: msg || '解析失败，请换线路' });
  const out = { parse: 0, url: url, header: { 'User-Agent': UA } };
  out.Header = out.header;
  const low = String(url).toLowerCase().split('?')[0];
  if (type === 'mp4' || low.indexOf('.mp4') >= 0) out.format = 'video/mp4';
  else out.format = MIME_HLS;
  return JSON.stringify(out);
}

async function play(flag, id, vipFlags) {
  try {
    let raw = id;
    if (Array.isArray(raw)) raw = raw.length ? raw[0] : '';
    raw = String(raw == null ? '' : raw).trim();
    if (!raw) return playResult('', '缺少播放地址');
    const pageUrl = /^https?:\/\//i.test(raw) ? raw : SITE.host + (raw.charAt(0) === '/' ? raw : '/' + raw);
    const html = await getHtml(pageUrl, true);
    if (!html) return playResult('', '播放页获取失败');
    const cfg = parsePlayerCfg(html);
    if (!cfg || !cfg.url) return playResult('', '播放页未找到 player_aaaa');
    if (/^https?:\/\/[^\s]+\.(m3u8|mp4|flv|mkv)/i.test(cfg.url)) return playResult(cfg.url);

    /* 解析服务：ppy.php 取 config → kk.php 换直链 */
    const title = cleanText(firstMatch(html, /<title>([^<]{1,160}?)-/));
    const ppy = SITE.parseHost + '/ppy.php?url=' + encodeURIComponent(cfg.url) +
      '&next=' + encodeURIComponent('//www.knvod.com' + (cfg.next || '')) +
      '&title=' + encodeURIComponent(title);
    const ppyHtml = await getHtml(ppy, true);
    if (!ppyHtml) return playResult('', '解析服务(ppy)无响应');
    const c2 = looseField(ppyHtml, 'url');
    if (!c2) return playResult('', '解析服务未返回 config');
    const key = sha256Hex(Math.floor(Date.now() / 3600000) * 3600 + 'knvod');
    const kkText = await postParse(SITE.parseHost + '/kk.php', {
      url: c2,
      pbgjz: looseField(ppyHtml, 'pbgjz'),
      dmkey: looseField(ppyHtml, 'dmkey'),
      key: key
    });
    if (!kkText) return playResult('', '解析服务(kk)无响应');
    let kk = {};
    try { kk = JSON.parse(kkText); } catch (e) { kk = {}; }
    const type = String(kk.type || '').toLowerCase();
    const cands = [];
    if (kk.vip) cands.push(kk.vip);
    if (kk.url && kk.url !== kk.vip) cands.push(kk.url);
    if (!cands.length) return playResult('', '解析失败：' + (kk.msg || '没有拿到直链'));
    for (let i = 0; i < cands.length; i++) {
      if (await probeStream(cands[i], type)) return playResult(cands[i], '', type);
    }
    return playResult(cands[0], '该线路暂时不可用，请换线路', type);
  } catch (e) {
    return playResult('', '播放异常：' + String(e && e.message ? e.message : e));
  }
}

async function search(key, quick, pg) {
  const page = Math.max(1, parseInt(pg || '1', 10) || 1);
  const kw = String(key == null ? '' : key).trim();
  if (!kw) return JSON.stringify({ page: page, pagecount: 1, limit: 30, total: 0, list: [] });
  try {
    const url = '/search/' + encodeURIComponent(kw) + '----------' + page + '---.html';
    const html = await getHtml(url);
    if (!html) return JSON.stringify({ page: page, pagecount: 1, limit: 30, total: 0, list: [diagVod('搜索页请求失败（站点有 cookie 挑战，稍后重试）', '0')] });
    const list = parseCards(html);
    const info = parsePageInfo(html);
    return JSON.stringify({
      page: page,
      pagecount: info.pagecount || (list.length ? 99 : 1),
      limit: 30,
      total: info.total || list.length,
      list: list
    });
  } catch (e) {
    return JSON.stringify({ page: page, pagecount: 1, limit: 30, total: 0, list: [diagVod('搜索异常：' + String(e && e.message ? e.message : e), '0')] });
  }
}

export function __jsEvalReturn() {
  return { init, home, homeVod, category, detail, play, search };
}
