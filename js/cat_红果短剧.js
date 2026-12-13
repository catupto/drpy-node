/*
 * 红果短剧 · App 端 cat 源（QuickJS 契约）
 * 目标：自动探测 http://192.168.1.9:8000 与 http://192.168.1.10:8000
 * 版本：v1.1  更新：2026-12-11
 * 契约要点：
 *  1) 入口导出 __jsEvalReturn() 返回 {init,home,homeVod,category,detail,play,search}
 *  2) 每个路由返回 JSON 字符串，不是对象
 *  3) 引擎无 URL/URLSearchParams/fetch/TextEncoder 等 Web API，需纯 JS 拼接
 *  4) play() 返回 {parse:0,url,header:{User-Agent},format:"video/mp4"}，不带 Referer
 *  5) 带版本自证：init 打印日志 + 第一条卡片 remarks 追加版本号
 */

const HOSTS = [
  'http://catup.v6.navy:8000',
  'http://192.168.1.10:8000',
  'https://hg.tinyyt.eu.org'
];
const UA   = 'Mozilla/5.0 (Linux; Android 13; SM-S9080) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const TIMEOUT = 20000;
const HOST_PROBE_TIMEOUT = 3000;
const HOST_TTL = 30000;
const PAGE_SIZE = 30;
const VERSION = '1.1';

let activeHost = '';
let hostCheckedAt = 0;
let hostPromise = null;
const apiKeys = {};       // 每个地址单独保存密钥（两个服务实例的密钥可能不同）
const keyPromises = {};
const categorySeen = {};  // tid -> [series_id...]
const versionMarked = {}; // 防止重复打版本号

/* ------------------------- 纯 JS URL / Query 工具 ------------------------- */
function encodeQuery(obj) {
  const parts = [];
  for (const k in obj) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) continue;
    const v = obj[k];
    if (v === null || v === undefined || v === '') continue;
    parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(v)));
  }
  return parts.join('&');
}

function buildUrl(host, path, params) {
  const q = encodeQuery(params || {});
  return host + path + (q ? '?' + q : '');
}

function paramsWithKey(params, key) {
  const out = {};
  for (const k in params || {}) {
    if (Object.prototype.hasOwnProperty.call(params, k)) out[k] = params[k];
  }
  out.api_key = key;
  return out;
}

/* ------------------------- 网络请求封装 ------------------------- */
async function rawReq(url, headers, timeout) {
  try {
    const r = await req(url, {
      method: 'GET',
      headers: headers || {},
      timeout: timeout || TIMEOUT,
      redirect: 1
    });
    // req 返回 {code, content, headers}
    return r;
  } catch (e) {
    return { code: 0, content: '', headers: {}, error: String(e) };
  }
}

// 真正并发探测两个地址：App 内使用 _http(enqueue)；测试台没有 _http 时退回 req。
function httpGetAsync(url, headers, timeout) {
  return new Promise(function (resolve) {
    let done = false;
    const finish = function (res) {
      if (done) return;
      done = true;
      resolve(res && typeof res === 'object' ? res : { code: '', headers: {}, content: '' });
    };
    try {
      if (typeof _http !== 'function') {
        let r;
        try {
          r = req(url, { method: 'GET', headers: headers || {}, timeout: timeout || TIMEOUT, redirect: 1 });
        } catch (e) {
          finish({ code: 0, headers: {}, content: '', error: String(e) });
          return;
        }
        Promise.resolve(r).then(finish, function (e) {
          finish({ code: 0, headers: {}, content: '', error: String(e) });
        });
        return;
      }
      let timer = null;
      try {
        timer = setTimeout(function () {
          finish({ code: '', headers: {}, content: '' });
        }, (timeout || TIMEOUT) + 1000);
      } catch (e) { /* ignore */ }
      _http(url, {
        method: 'GET',
        headers: headers || {},
        timeout: timeout || TIMEOUT,
        redirect: 1,
        complete: function (res) {
          if (timer) clearTimeout(timer);
          finish(res);
        }
      });
    } catch (e) {
      finish({ code: 0, headers: {}, content: '', error: String(e) });
    }
  });
}

function jsonParse(text, fallback) {
  try { return JSON.parse(text); } catch (e) { return fallback; }
}

/* ------------------------- 自动选择可用地址 ------------------------- */
async function probeHost(host) {
  const r = await httpGetAsync(host + '/health', { Accept: 'application/json' }, HOST_PROBE_TIMEOUT);
  return !!(r && Number(r.code) === 200 && r.content);
}

async function selectHost(exclude) {
  if (hostPromise) return hostPromise;
  const candidates = HOSTS.filter(function (h) { return h !== exclude; });
  hostPromise = (async () => {
    const checks = await Promise.all(candidates.map(async function (host) {
      return { host: host, ok: await probeHost(host) };
    }));
    const healthy = checks.filter(function (x) { return x.ok; });
    if (!healthy.length) {
      throw new Error('所有网站地址均不可用');
    }
    // 原地址仍可用时保持粘性；否则按 HOSTS 顺序选择第一个可用地址。
    let chosen = '';
    for (const x of healthy) {
      if (x.host === activeHost) { chosen = x.host; break; }
    }
    if (!chosen) chosen = healthy[0].host;
    activeHost = chosen;
    hostCheckedAt = Date.now();
    return chosen;
  })();
  try {
    return await hostPromise;
  } finally {
    hostPromise = null;
  }
}

async function ensureHost(exclude) {
  if (activeHost && activeHost !== exclude && Date.now() - hostCheckedAt < HOST_TTL) {
    return activeHost;
  }
  return selectHost(exclude);
}

function invalidateHost(host) {
  if (activeHost === host) {
    activeHost = '';
    hostCheckedAt = 0;
  }
}

/* ------------------------- 密钥管理（按地址隔离） ------------------------- */
async function getApiKey(host, force) {
  if (apiKeys[host] && !force) return apiKeys[host];
  if (keyPromises[host] && !force) return keyPromises[host];
  keyPromises[host] = (async () => {
    const r = await rawReq(host + '/api-key', {}, 8000);
    if (!r || Number(r.code) !== 200) {
      const msg = r && r.error ? r.error : ('HTTP ' + (r && r.code));
      throw new Error('获取 api_key 失败：' + msg);
    }
    const j = jsonParse(r.content, {});
    const k = j && j.api_key;
    if (!k) throw new Error('api_key 接口未返回密钥');
    apiKeys[host] = k;
    return k;
  })();
  try {
    return await keyPromises[host];
  } finally {
    delete keyPromises[host];
  }
}

/* ------------------------- 统一业务 GET（自动切换 + 401 刷新） ------------------------- */
async function apiGet(path, params) {
  let exclude = '';
  let lastError = '';
  for (let attempt = 0; attempt < HOSTS.length; attempt++) {
    const host = await ensureHost(exclude);
    let key;
    try {
      key = await getApiKey(host, false);
    } catch (e) {
      lastError = String(e);
      invalidateHost(host);
      exclude = host;
      continue;
    }

    let r = await rawReq(
      buildUrl(host, path, paramsWithKey(params, key)),
      { 'x-api-key': key, Accept: 'application/json' },
      TIMEOUT
    );
    let code = Number(r && r.code);

    if (code === 401) {
      // 当前服务实例的密钥可能已刷新，强制换新一次。
      delete apiKeys[host];
      try {
        key = await getApiKey(host, true);
        r = await rawReq(
          buildUrl(host, path, paramsWithKey(params, key)),
          { 'x-api-key': key, Accept: 'application/json' },
          TIMEOUT
        );
        code = Number(r && r.code);
      } catch (e) {
        lastError = String(e);
        invalidateHost(host);
        exclude = host;
        continue;
      }
    }

    if (code >= 200 && code < 300) {
      return jsonParse(r.content, {});
    }

    // 网络错误或服务端错误：切换到另一个地址再试。
    if (code === 0 || code === '' || code >= 500 || code === 401) {
      lastError = (r && r.error ? r.error : ('HTTP ' + code));
      invalidateHost(host);
      exclude = host;
      continue;
    }

    const detail = r && r.content ? r.content.slice(0, 200) : '';
    throw new Error('接口请求失败：HTTP ' + code + (detail ? ' - ' + detail : ''));
  }
  throw new Error('所有网站地址均不可用' + (lastError ? '：' + lastError : ''));
}

/* ------------------------- 封面代理 ------------------------- */
function proxyCover(u) {
  if (!u) return '';
  if (u.startsWith('data:')) return u;
  const host = activeHost || HOSTS[0];
  return host + '/img?url=' + encodeURIComponent(u);
}

/* ------------------------- 版本自证工具 ------------------------- */
function markVersion(list) {
  if (Array.isArray(list) && list.length && !versionMarked[VERSION]) {
    const first = list[0];
    if (first && typeof first === 'object') {
      first.vod_remarks = (first.vod_remarks ? first.vod_remarks + ' ' : '') + 'v' + VERSION;
      versionMarked[VERSION] = true;
    }
  }
}

/* ------------------------- 诊断卡 ------------------------- */
function diagVod(reason, extraId) {
  const id = 'diag:' + (extraId || 'err');
  return {
    vod_id: id,
    vod_name: '红果短剧：暂时取不到数据',
    vod_pic: '',
    vod_remarks: '点击查看原因',
    vod_content: reason,
    vod_play_from: '提示',
    vod_play_url: ''
  };
}

/* ------------------------- 固定分类 ------------------------- */
const CLASSES = [
  { type_id: '1', type_name: '推荐榜' },
  { type_id: '2', type_name: '热播榜' },
  { type_id: '3', type_name: '新剧榜' },
  { type_id: '4', type_name: '短剧·最新' },
  { type_id: '5', type_name: '短剧·最热' },
  { type_id: '6', type_name: '漫剧·最新' },
  { type_id: '7', type_name: '漫剧·最热' },
  { type_id: '8', type_name: 'AI短剧·最新' },
  { type_id: '9', type_name: 'AI短剧·最热' }
];

const CLASS_SPEC = {
  '1': { kind: 'rank', board: 'recommend' },
  '2': { kind: 'rank', board: 'hot' },
  '3': { kind: 'rank', board: 'new' },
  '4': { kind: 'latest', genre: 'short_play' },
  '5': { kind: 'browse', genre: 'short_play', sort: 'hot_score' },
  '6': { kind: 'latest', genre: 'comic_series' },
  '7': { kind: 'browse', genre: 'comic_series', sort: 'hot_score' },
  '8': { kind: 'latest', genre: 'ai_series' },
  '9': { kind: 'browse', genre: 'ai_series', sort: 'hot_score' }
};

/* 兼容中文名/序号 */
function resolveTid(tid) {
  const s = String(tid || '').trim();
  if (!s) return '1';
  if (CLASS_SPEC[s]) return s;           // 直接匹配 type_id
  for (const c of CLASSES) {
    if (c.type_name === s) return c.type_id;
  }
  const n = parseInt(s, 10);
  if (n >= 1 && n <= CLASSES.length) return CLASSES[n - 1].type_id;
  return '1';
}

/* ------------------------- 列表项映射 ------------------------- */
function mapItem(item, typeName) {
  const epCnt = Number(item.episode_cnt) || 0;
  const score = item.score ? ('评分 ' + item.score) : '';
  const today = item.today ? '今日' : '';
  const hot = item.hot ? ('热度 ' + item.hot) : '';
  const cat = item.category ? ('分类 ' + String(item.category).replace(/[,，]/g, ' ')) : '';
  const parts = [epCnt ? epCnt + '集' : '', score, today, hot, cat].filter(Boolean);
  const remarks = parts.join(' · ');
  return {
    vod_id: String(item.series_id),
    vod_name: String(item.title || '未命名'),
    vod_pic: proxyCover(item.cover),
    vod_remarks: remarks,
    type_name: typeName || ''
  };
}

/* ------------------------- 六个路由 ------------------------- */
function init(cfg) {
  try {
    // 清理缓存：App 切换配置/重载时会传 skey
    if (cfg && cfg.skey) {
      for (const k in categorySeen) delete categorySeen[k];
      for (const k in versionMarked) delete versionMarked[k];
    }
  } catch (e) { /* ignore */ }
  console.log('[红果短剧] v' + VERSION + ' init hosts=' + HOSTS.join(','));
  return true;
}

async function home() {
  const classes = CLASSES.slice();
  return JSON.stringify({ class: classes, filters: {} });
}

async function homeVod() {
  return JSON.stringify({ list: [] });
}

async function category(tid, pg, filter, extend) {
  const page = parseInt(pg, 10) > 0 ? parseInt(pg, 10) : 1;
  const typeId = resolveTid(tid);
  const spec = CLASS_SPEC[typeId] || CLASS_SPEC['1'];
  const typeName = (CLASSES.find(c => c.type_id === typeId) || {}).type_name || spec.board || spec.genre || '';

  try {
    const params = { limit: String(PAGE_SIZE) };
    const seen = categorySeen[typeId] || [];
    if (page > 1 && seen.length) {
      params.seen = encodeURIComponent(seen.slice(-120).join(','));
    }
    let path, j;
    if (spec.kind === 'rank') {
      params.board = spec.board;
      if (page > 1) params.offset = String((page - 1) * PAGE_SIZE);
      j = await apiGet('/rank', params);
    } else if (spec.kind === 'latest') {
      params.genre = spec.genre;
      params.only_today = 'false';
      if (page > 1) params.offset = String((page - 1) * PAGE_SIZE);
      j = await apiGet('/latest', params);
    } else { // browse
      params.genre = spec.genre;
      params.sort = spec.sort || 'online_time';
      if (page > 1) params.offset = String((page - 1) * PAGE_SIZE);
      j = await apiGet('/browse', params);
    }

    const rawItems = Array.isArray(j.items) ? j.items : [];
    const items = rawItems.map(it => mapItem(it, typeName));
    const hasMore = (j.has_more === true) ||
                    (typeof j.next_offset !== 'undefined' && j.next_offset) ||
                    (rawItems.length === PAGE_SIZE);
    const total = rawItems.length + (hasMore ? 1 : 0);
    const pagecount = hasMore ? page + 1 : Math.max(1, page);

    // 记录 seen
    const newSeen = rawItems.map(it => String(it.series_id)).filter(Boolean);
    if (newSeen.length) {
      const merged = (categorySeen[typeId] || []).concat(newSeen);
      // 去重保留最近
      const uniq = [];
      const set = {};
      for (let i = merged.length - 1; i >= 0; i--) {
        if (!set[merged[i]]) { set[merged[i]] = true; uniq.push(merged[i]); }
      }
      categorySeen[typeId] = uniq.reverse().slice(-500);
    }

    markVersion(items);
    return JSON.stringify({ page: page, pagecount: pagecount, limit: PAGE_SIZE, total: total, list: items });
  } catch (e) {
    const err = String(e);
    return JSON.stringify({ page: page, pagecount: 1, limit: PAGE_SIZE, total: 1, list: [diagVod('分类请求失败：' + err, typeId)] });
  }
}

async function detail(ids) {
  const raw = Array.isArray(ids) ? ids[0] : ids;
  const sid = String(raw || '').trim();
  if (!sid) return JSON.stringify({ list: [] });

  try {
    const j = await apiGet('/episodes', { series_id: sid });
    const meta = j.meta || {};
    const eps = Array.isArray(j.episodes) ? j.episodes : [];
    if (!eps.length) {
      return JSON.stringify({ list: [diagVod('该剧暂无剧集', sid)] });
    }

    const from = '红果短剧';
    const lines = eps.map(e => {
      const idx = Number(e.index) || 0;
      const title = (e.title && e.title.trim()) ? String(e.title).trim() : ('第 ' + idx + ' 集');
      const vid = String(e.vid || '');
      return title + '$' + vid;
    }).join('#');

    // 简介与演员
    let content = meta.abstract ? String(meta.abstract) : '';
    if (meta.copyright) content += '\n制作方：' + meta.copyright;
    if (meta.status) content += '\n状态：' + meta.status;
    if (meta.category && meta.category.length) content += '\n分类：' + meta.category.join(' / ');
    if (meta.celebrities && meta.celebrities.length) {
      const names = meta.celebrities.map(c => c.演员 || c.name || '').filter(Boolean);
      if (names.length) content += '\n主演：' + names.slice(0, 10).join('、');
    }

    const vod = {
      vod_id: sid,
      vod_name: String(meta.title || '未知剧集'),
      vod_pic: proxyCover(meta.cover),
      vod_remarks: (Number(meta.episode_cnt) || eps.length) + '集' + (meta.status ? ' · ' + meta.status : ''),
      vod_content: content,
      vod_play_from: from,
      vod_play_url: lines,
      vod_year: '',
      vod_area: '',
      vod_actor: '',
      vod_director: ''
    };
    return JSON.stringify({ list: [vod] });
  } catch (e) {
    return JSON.stringify({ list: [diagVod('详情请求失败：' + String(e), sid)] });
  }
}

async function play(flag, id) {
  const vid = String(id || '').trim();
  if (!vid) return JSON.stringify({ parse: 0, url: '', msg: '缺少播放标识' });

  let exclude = '';
  let lastError = '';
  try {
    for (let attempt = 0; attempt < HOSTS.length; attempt++) {
      const host = await ensureHost(exclude);
      try {
        const key = await getApiKey(host, false);
        const url = host + '/stream?vid=' + encodeURIComponent(vid) + '&api_key=' + encodeURIComponent(key);
        return JSON.stringify({
          parse: 0,
          url: url,
          header: { 'User-Agent': UA },
          format: 'video/mp4'
        });
      } catch (e) {
        lastError = String(e);
        invalidateHost(host);
        exclude = host;
      }
    }
    throw new Error(lastError || '所有网站地址均不可用');
  } catch (e) {
    return JSON.stringify({ parse: 0, url: '', msg: '播放地址获取失败：' + String(e) });
  }
}

async function search(wd, quick, pg) {
  const page = parseInt(pg, 10) > 0 ? parseInt(pg, 10) : 1;
  const keyword = String(wd || '').trim();
  if (!keyword) return JSON.stringify({ page: page, pagecount: 1, limit: PAGE_SIZE, total: 0, list: [] });

  try {
    const params = { q: keyword, limit: String(PAGE_SIZE) };
    if (page > 1) params.offset = String((page - 1) * PAGE_SIZE);
    const j = await apiGet('/search', params);
    const raw = Array.isArray(j.results) ? j.results : [];
    const items = raw.map(it => mapItem(it, '搜索'));
    const hasMore = (j.has_more === true) ||
                    (typeof j.next_offset !== 'undefined' && j.next_offset) ||
                    (raw.length === PAGE_SIZE);
    const total = raw.length + (hasMore ? 1 : 0);
    const pagecount = hasMore ? page + 1 : Math.max(1, page);
    markVersion(items);
    return JSON.stringify({ page: page, pagecount: pagecount, limit: PAGE_SIZE, total: total, list: items });
  } catch (e) {
    return JSON.stringify({ page: page, pagecount: 1, limit: PAGE_SIZE, total: 1, list: [diagVod('搜索请求失败：' + String(e), 'search')] });
  }
}

/* ------------------------- 导出 ------------------------- */
export function __jsEvalReturn() {
  return { init, home, homeVod, category, detail, play, search };
}