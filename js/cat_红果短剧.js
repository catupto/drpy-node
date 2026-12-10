/*
 * App 端 cat 源（QuickJS 契约）——红果短剧 v1.0
 * 生成时间：2026-12-07
 *
 * 站点：https://hongguoduanju.com
 * 类型：短剧（[短]）
 *
 * 数据层：红果官网 SSR 分类/榜单/详情 + 官网公开 JSON 搜索接口。
 * 播放层：POST /api/video/protected/fallback-play-info，返回 H.264 明文 MP4。
 *
 * 当前边界：红果官网对匿名访客只公开每部剧前 5 集，详情中的完整集数
 * 仍由站方展示，本源不会伪造不存在的分集。
 *
 * 契约要点：
 *  1) 六个路由全部返回 JSON 字符串。
 *  2) 不依赖 URL / fetch / TextEncoder / Node API。
 *  3) play 返回 parse=0、format=video/mp4，播放头只给 User-Agent。
 */

const SITE = {
  name: '红果短剧',
  version: 'v1.0',
  hosts: [
    'https://hongguoduanju.com',
    'https://www.hongguoduanju.com'
  ],
  classes: [
    { type_id: 'real', type_name: '真人剧' },
    { type_id: 'comic', type_name: '漫剧' },
    { type_id: 'ai', type_name: 'AI剧' },
    { type_id: 'rank_hot', type_name: '红果热播榜' },
    { type_id: 'rank_real', type_name: '真人剧热播榜' },
    { type_id: 'rank_comic', type_name: '漫剧热播榜' },
    { type_id: 'rank_ai', type_name: 'AI剧热播榜' }
  ],
  category_paths: {
    real: '/category/real-drama',
    comic: '/category/comic-drama',
    ai: '/category/ai-drama'
  },
  rank_paths: {
    rank_hot: 'hot-drama',
    rank_real: 'hot-real-drama',
    rank_comic: 'hot-comic-drama',
    rank_ai: 'hot-ai-drama'
  }
};

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';
const TIMEOUT = 30000;
const PAGE_SIZE = 24;
const CACHE_TTL = 180000;
const MAX_SEARCH_KEYWORD = 30;

let cacheStore = {};

function str(value, fallback) {
  const s = String(value == null ? (fallback == null ? '' : fallback) : value).trim();
  return s;
}

function pageOf(value) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

function enc(value) {
  return encodeURIComponent(str(value));
}

function cleanUrl(value) {
  return str(value)
    .replace(/\\\//g, '/')
    .replace(/\\u0026/g, '&');
}

function now() {
  return Date.now();
}

function cacheGet(key) {
  const row = cacheStore[key];
  if (!row) return '';
  if (now() - row.time > CACHE_TTL) {
    delete cacheStore[key];
    return '';
  }
  return row.value;
}

function cacheSet(key, value) {
  cacheStore[key] = { time: now(), value: value };
  return value;
}

function responseText(resp) {
  if (!resp) return '';
  if (typeof resp.content === 'string') return resp.content;
  if (resp.content == null) return '';
  try {
    if (typeof resp.content === 'object' && resp.content.length != null) {
      let out = '';
      for (let i = 0; i < resp.content.length; i++) out += String.fromCharCode(resp.content[i] & 255);
      return out;
    }
  } catch (e) {}
  return str(resp.content);
}

async function requestText(path, options) {
  const opts = options || {};
  const hosts = opts.hosts || SITE.hosts;
  let lastError = null;
  for (let i = 0; i < hosts.length; i++) {
    const url = hosts[i] + path;
    try {
      const headers = {
        'User-Agent': opts.ua || UA,
        'Accept': opts.accept || 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9'
      };
      if (opts.headers && typeof opts.headers === 'object') {
        const keys = Object.keys(opts.headers);
        for (let k = 0; k < keys.length; k++) headers[keys[k]] = opts.headers[keys[k]];
      }
      const resp = await req(url, {
        method: opts.method || 'GET',
        headers: headers,
        body: opts.body == null ? undefined : opts.body,
        timeout: opts.timeout || TIMEOUT
      });
      const code = Number(resp && resp.code != null ? resp.code : (resp && resp.status != null ? resp.status : 200));
      const text = responseText(resp);
      if (code >= 200 && code < 300 && text) return text;
      lastError = new Error('HTTP ' + code);
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError || new Error('请求失败');
}

function parseJson(text) {
  try {
    return JSON.parse(str(text));
  } catch (e) {
    return null;
  }
}

/*
 * 从 SSR HTML 的 `_ROUTER_DATA = {...}` 中提取完整 JSON。
 * 不能用第一个 '}' 截断，因为对象内含大量嵌套结构和字符串。
 */
function extractRouterData(html) {
  const source = str(html);
  const marker = source.indexOf('_ROUTER_DATA');
  if (marker < 0) throw new Error('页面没有 _ROUTER_DATA');
  const first = source.indexOf('{', marker);
  if (first < 0) throw new Error('_ROUTER_DATA 格式错误');

  let depth = 0;
  let quote = false;
  let escaped = false;
  for (let i = first; i < source.length; i++) {
    const ch = source.charAt(i);
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') quote = false;
      continue;
    }
    if (ch === '"') {
      quote = true;
      continue;
    }
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') {
      depth--;
      if (depth === 0) {
        const data = parseJson(source.slice(first, i + 1));
        if (!data) throw new Error('_ROUTER_DATA 不是合法 JSON');
        return data;
      }
    }
  }
  throw new Error('_ROUTER_DATA 不完整');
}

async function routerData(path) {
  const key = 'router:' + path;
  const cached = cacheGet(key);
  if (cached) {
    try { return JSON.parse(cached); } catch (e) {}
  }
  const html = await requestText(path);
  const data = extractRouterData(html);
  cacheSet(key, JSON.stringify(data));
  return data;
}

async function jsonApi(path) {
  const key = 'json:' + path;
  const cached = cacheGet(key);
  if (cached) {
    const parsed = parseJson(cached);
    if (parsed) return parsed;
  }
  const text = await requestText(path, { accept: 'application/json, text/plain, */*' });
  const data = parseJson(text);
  if (!data) throw new Error('接口未返回合法 JSON');
  cacheSet(key, text);
  return data;
}

function itemSource(item) {
  if (item && item.video_data && typeof item.video_data === 'object') return item.video_data;
  return item || {};
}

function itemToVod(item) {
  const source = itemSource(item);
  const id = str(source.series_id || source.seriesId || item.seriesId || item.id || item.keyword);
  const name = str(source.series_name || source.series_title || source.title || item.title || item.name);
  if (!id || !name) return null;

  let remark = str(source.episode_right_text);
  if (!remark) {
    const count = Number(source.episode_cnt || source.series_episode_info && source.series_episode_info.episode_cnt || source.episodeCount || 0);
    if (count > 0) remark = '全' + count + '集';
  }
  const tags = Array.isArray(source.tags) ? source.tags : [];
  const categories = Array.isArray(source.category_list) ? source.category_list : [];
  const typeName = tags.length
    ? tags.slice(0, 5).join('/')
    : categories.slice(0, 5).map(function (v) { return str(v && v.name ? v.name : v); }).filter(Boolean).join('/');

  return {
    vod_id: id,
    vod_name: name,
    vod_pic: cleanUrl(source.series_cover || source.cover || source.seriesCover),
    vod_remarks: remark,
    vod_content: str(source.series_intro || source.description || source.intro),
    type_name: typeName,
    vod_year: '',
    vod_area: '',
    vod_actor: '',
    vod_director: ''
  };
}

function uniqueVods(items) {
  const out = [];
  const seen = {};
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item) continue;
    const id = str(item.vod_id);
    if (!id || seen[id]) continue;
    seen[id] = true;
    out.push(item);
  }
  return out;
}

function applyVersionBadge(list) {
  if (!Array.isArray(list) || !list.length) return list;
  let pics = 0;
  for (let i = 0; i < list.length; i++) if (list[i] && list[i].vod_pic) pics++;
  const badge = SITE.version + ' 卡' + list.length + ' 图' + pics;
  const oldRemark = str(list[0].vod_remarks);
  if (oldRemark.indexOf(SITE.version) >= 0) return list;
  list[0].vod_remarks = (oldRemark ? oldRemark + ' ' : '') + badge;
  return list;
}

function findCategoryPayload(data) {
  const loader = data && data.loaderData ? data.loaderData : {};
  if (loader['category_$']) return loader['category_$'];
  const keys = Object.keys(loader);
  for (let i = 0; i < keys.length; i++) {
    if (keys[i].indexOf('category_') === 0 && loader[keys[i]]) return loader[keys[i]];
  }
  return null;
}

function findRankPayload(data) {
  const loader = data && data.loaderData ? data.loaderData : {};
  const keys = Object.keys(loader);
  for (let i = 0; i < keys.length; i++) {
    const value = loader[keys[i]];
    if (value && value.content && Array.isArray(value.content.rankList)) return value.content;
  }
  return null;
}

async function categoryPayload(tid, page) {
  const typeId = str(tid, 'real') === '1' ? 'real' : str(tid, 'real');
  if (SITE.category_paths[typeId]) {
    const path = SITE.category_paths[typeId] + (page > 1 ? '?page=' + page : '');
    const payload = findCategoryPayload(await routerData(path));
    if (!payload) throw new Error('分类页没有列表数据');
    return {
      list: Array.isArray(payload.recommendList) ? payload.recommendList : [],
      pagination: payload.pagination || {}
    };
  }

  const route = SITE.rank_paths[typeId];
  if (!route) throw new Error('不支持的分类');
  const path = '/rank/' + route + (page > 1 ? '?page=' + page : '');
  const payload = findRankPayload(await routerData(path));
  if (!payload) throw new Error('榜单页没有列表数据');
  return {
    list: Array.isArray(payload.rankList) ? payload.rankList : [],
    pagination: payload.pagination || {}
  };
}

/* -------------------------------- 六个路由 -------------------------------- */

function init(cfg) {
  cacheStore = {};
  console.log('[' + SITE.name + '] ' + SITE.version + ' init');
  return true;
}

async function home(filter) {
  const filters = {};
  for (let i = 0; i < SITE.classes.length; i++) filters[SITE.classes[i].type_id] = [];
  return JSON.stringify({ class: SITE.classes, filters: filters });
}

async function homeVod() {
  try {
    const payload = await categoryPayload('real', 1);
    const list = applyVersionBadge(uniqueVods(payload.list.map(itemToVod).filter(Boolean)).slice(0, PAGE_SIZE));
    return JSON.stringify({ list: list });
  } catch (e) {
    return JSON.stringify({ list: [] });
  }
}

async function category(tid, pg, filter, extend) {
  const page = pageOf(pg);
  try {
    const payload = await categoryPayload(tid, page);
    const list = applyVersionBadge(uniqueVods(payload.list.map(itemToVod).filter(Boolean)));
    const pagination = payload.pagination || {};
    const totalPages = Math.max(1, Number(pagination.totalPages || (list.length ? page + 1 : page)));
    const total = Math.max(0, Number(pagination.total || list.length));
    return JSON.stringify({
      page: page,
      pagecount: totalPages,
      limit: PAGE_SIZE,
      total: total,
      list: list
    });
  } catch (e) {
    return JSON.stringify({ page: page, pagecount: 1, limit: PAGE_SIZE, total: 0, list: [] });
  }
}

async function detail(id) {
  try {
    let raw = id;
    if (Array.isArray(raw)) raw = raw.length ? raw[0] : '';
    raw = str(raw);
    if (!raw) return JSON.stringify({ list: [] });

    const data = await routerData('/detail?series_id=' + enc(raw));
    const loader = data && data.loaderData ? data.loaderData : {};
    const page = loader.detail_page || {};
    const series = page.seriesDetail || {};
    if (!series || typeof series !== 'object') return JSON.stringify({ list: [] });

    const vids = Array.isArray(series.vid_list) ? series.vid_list.map(function (v) { return str(v); }).filter(Boolean) : [];
    const episodeCount = Number(series.episode_cnt || (series.series_episode_info && series.series_episode_info.episode_cnt) || 0);
    const accessible = Number(series.accessible_episode_cnt || vids.length || 0);
    const episodes = [];
    for (let i = 0; i < vids.length; i++) episodes.push('第' + (i + 1) + '集$' + vids[i]);

    const tags = Array.isArray(series.tags) ? series.tags : [];
    const celebrities = Array.isArray(series.celebrities) ? series.celebrities : [];
    const actors = celebrities.slice(0, 8).map(function (v) { return str(v && v.nickname); }).filter(Boolean).join(',');
    let remark = str(series.episode_right_text);
    if (!remark && episodeCount > 0) remark = '全' + episodeCount + '集';
    if (accessible > 0 && accessible < episodeCount) remark = (remark ? remark + ' ' : '') + '官网可播' + accessible + '集';

    const vod = {
      vod_id: str(series.series_id, raw),
      vod_name: str(series.series_name || series.series_title, '未知短剧'),
      vod_pic: cleanUrl(series.series_cover),
      vod_remarks: remark,
      vod_content: str(series.series_intro),
      type_name: tags.slice(0, 5).join('/'),
      vod_year: '',
      vod_area: '',
      vod_actor: actors,
      vod_director: '',
      vod_play_from: '红果官网试看',
      vod_play_url: episodes.join('#')
    };
    return JSON.stringify({ list: [vod] });
  } catch (e) {
    return JSON.stringify({ list: [] });
  }
}

function playResult(url, message) {
  if (!url) return JSON.stringify({ parse: 0, url: '', msg: message || '播放解析失败' });
  return JSON.stringify({
    parse: 0,
    url: url,
    header: { 'User-Agent': UA },
    Header: { 'User-Agent': UA },
    format: 'video/mp4'
  });
}

async function play(flag, id) {
  try {
    let raw = id;
    if (Array.isArray(raw)) raw = raw.length ? raw[0] : '';
    raw = str(raw);
    if (!raw) return playResult('', '缺少分集 ID');

    const body = JSON.stringify({ item_id: raw });
    const text = await requestText('/api/video/protected/fallback-play-info', {
      method: 'POST',
      body: body,
      accept: 'application/json, text/plain, */*',
      headers: {
        'Content-Type': 'application/json',
        'Referer': 'https://hongguoduanju.com/',
        'Origin': 'https://hongguoduanju.com'
      }
    });
    const data = parseJson(text);
    const url = cleanUrl(data && data.main_url);
    if (!/^https?:\/\//i.test(url)) return playResult('', data && data.base_resp && data.base_resp.StatusMessage ? data.base_resp.StatusMessage : '官网未返回播放地址');
    return playResult(url);
  } catch (e) {
    return playResult('', '播放接口请求失败');
  }
}

async function search(wd, quick, pg) {
  const page = pageOf(pg);
  let keyword = str(wd);
  if (!keyword) return JSON.stringify({ page: page, pagecount: 1, limit: 10, total: 0, list: [] });
  const chars = Array.from(keyword).slice(0, MAX_SEARCH_KEYWORD);
  keyword = chars.join('');

  try {
    const path = '/api/search/result?query=' + enc(keyword) + '&page=' + page;
    const data = await jsonApi(path);
    const rows = Array.isArray(data.searchList) ? data.searchList : [];
    const mapped = uniqueVods(rows.map(itemToVod).filter(Boolean));
    // 官网搜索接口会混入语义相似结果，甚至对无关英文串返回宽泛推荐。
    // App 搜索应保留用户输入的确定性，因此只展示片名中确实包含关键词的结果。
    const needle = keyword.replace(/\s+/g, '').toLowerCase();
    const list = applyVersionBadge(mapped.filter(function (vod) {
      const name = str(vod.vod_name).replace(/\s+/g, '').toLowerCase();
      return needle && name.indexOf(needle) >= 0;
    }));
    const totalPages = list.length && data.hasMore ? page + 1 : page;
    const total = list.length;
    return JSON.stringify({
      page: Number(data.pageNum || page),
      pagecount: Math.max(1, totalPages),
      limit: 10,
      total: total,
      list: list
    });
  } catch (e) {
    return JSON.stringify({ page: page, pagecount: 1, limit: 10, total: 0, list: [] });
  }
}

/* --------------------------------- 导出 --------------------------------- */

export function __jsEvalReturn() {
  return { init, home, homeVod, category, detail, play, search };
}
