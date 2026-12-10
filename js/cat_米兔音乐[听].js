/*
 * 猫源（App 端 cat 源 / QuickJS 契约）——由 /home/spider/py/米兔音乐[听].py 转换
 *
 * 站点：https://api.qqmp3.vip （网页 https://www.qqmp3.vip）
 * 类型：音乐 / 音频（[听]）
 *
 * ★ 与 py 版严格对齐（App 里显示的分类、条目字段、详情、播放结构都和 py 版一致）：
 *   1) 分类 type_id 直接用 py 的 URL 片段：songs.php / songs.php?type=new / songs.php?type=rand
 *      —— 这样 App 站点配置里写死的分类 id 也能对上，不会只剩一两个分类。
 *   2) home() 给每个 type_id 都配一个 filters 项（py 版就是 filters[url_key] = []）。
 *   3) 列表条目字段与 py 完全一致：vod_id = "rid|pic"，vod_name/vod_pic/vod_remarks/vod_content。
 *   4) 分页字段与 py 的 _page_result 一致：limit=20、total=99999、pagecount=5000。
 *   5) detail 返回单集「播放$rid|pic」；play 用 /api/kw.php?rid= 取直链 + 歌词。
 *
 * 契约要点（App 侧）：
 *   - 六个路由全部返回 JSON 字符串，不是对象。
 *   - 引擎没有 URL/fetch/TextEncoder：地址全部字符串拼接。
 *   - play 返回 format:'audio/mpeg'，歌词走 Result 的 lrc 字段，封面走 artwork 字段。
 *   - 播放头只给 User-Agent，不给 Referer。
 */

const HOST = 'https://api.qqmp3.vip';
const SITE_NAME = '米兔音乐';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const TIMEOUT = 12000;
const PAGE_LIMIT = 20;
const PAGE_TOTAL = 99999;

// 分类：type_id 与 py 版 cate_map 的 key 完全一致
const CATE_LIST = [
  { type_id: 'songs.php', type_name: '热门歌曲' },
  { type_id: 'songs.php?type=new', type_name: '新歌曲' },
  { type_id: 'songs.php?type=rand', type_name: '随机歌曲' },
];

const SITE_HEADERS = {
  'User-Agent': UA,
  Accept: '*/*',
  Referer: 'https://www.qqmp3.vip/',
  'Accept-Language': 'zh-CN,zh;q=0.9',
};

// rid -> {name, artist, pic}，列表/搜索时顺手缓存，详情页回显标题用（App 端不落盘）
let SONG_CACHE = {};

/* ------------------------------- 基础工具 ------------------------------- */

function str(value) { return value === null || value === undefined ? '' : String(value); }

function numOf(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : (fallback || 0);
}

function pageOf(value) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

function jsonParse(text, fallback) {
  const fb = fallback === undefined ? {} : fallback;
  if (text && typeof text === 'object') return text;
  try { return JSON.parse(text); } catch (e) { return fb; }
}

async function httpGet(url) {
  try {
    const resp = await req(url, { method: 'GET', headers: SITE_HEADERS, timeout: TIMEOUT });
    if (resp && typeof resp.content === 'string') return resp.content;
  } catch (e) {}
  return '';
}

async function getJson(url) {
  return jsonParse(await httpGet(url), {});
}

// 与 py 的 _page_result 一致
function pageResult(list, page) {
  return {
    list: list,
    page: page,
    pagecount: Math.ceil((PAGE_TOTAL + PAGE_LIMIT - 1) / PAGE_LIMIT),
    limit: PAGE_LIMIT,
    total: PAGE_TOTAL,
  };
}

/* -------------------------------- 数据映射 -------------------------------- */

function clean(text) {
  return str(text).replace(/[|#$]/g, ' ').trim();
}

// 与 py 的 _format_vod 一致：vod_id = rid|pic
function formatVod(item) {
  const rid = str(item.rid);
  const pic = str(item.pic);
  const name = clean(item.name);
  const artist = clean(item.artist);
  if (rid) SONG_CACHE[rid] = { name: name, artist: artist, pic: pic };
  return {
    vod_id: rid + '|' + pic,
    vod_name: name,
    vod_pic: pic,
    vod_remarks: artist,
    vod_content: artist,
  };
}

function listOf(payload) {
  const data = payload && payload.data;
  if (!data || !data.length) return [];
  const out = [];
  for (let i = 0; i < data.length; i++) {
    const vod = formatVod(data[i]);
    if (vod.vod_id !== '|') out.push(vod);
  }
  return out;
}

function apiUrlOf(tid) {
  const t = str(tid).trim();
  if (!t) return HOST + '/api/songs.php';
  if (t.indexOf('/api/') === 0) return HOST + t;
  if (t.indexOf('songs.php') === 0) return HOST + '/api/' + t;
  return HOST + '/api/songs.php?type=' + encodeURIComponent(t);
}

/* -------------------------------- 六个路由 -------------------------------- */

function init(cfg) {
  return true;
}

function home(filter) {
  const classes = [];
  const filters = {};
  for (let i = 0; i < CATE_LIST.length; i++) {
    classes.push({ type_id: CATE_LIST[i].type_id, type_name: CATE_LIST[i].type_name });
    filters[CATE_LIST[i].type_id] = [];
  }
  return JSON.stringify({ class: classes, filters: filters });
}

async function homeVod() {
  // py 版：homeVideoContent = categoryContent('songs.php?type=rand', 1)
  const list = listOf(await getJson(apiUrlOf('songs.php?type=rand')));
  return JSON.stringify({ list: list });
}

async function category(tid, pg, filter, extend) {
  const page = pageOf(pg);
  const list = listOf(await getJson(apiUrlOf(tid)));
  return JSON.stringify(pageResult(list, page));
}

async function detail(id) {
  let raw = id;
  if (Array.isArray(raw)) raw = raw.length ? raw[0] : '';
  raw = str(raw).trim();
  if (!raw) return JSON.stringify({ list: [] });
  const parts = raw.split('|');
  const rid = parts[0];
  const pic = parts[1] || '';
  const cached = SONG_CACHE[rid] || { name: '', artist: '', pic: pic };
  const name = cached.name || '';
  const artist = cached.artist || '';
  return JSON.stringify({
    list: [{
      vod_id: raw,
      vod_name: name || '歌曲',
      vod_pic: cached.pic || pic,
      vod_remarks: artist,
      vod_content: artist,
      vod_actor: artist,
      vod_play_from: SITE_NAME,
      vod_play_url: '播放$' + raw,
    }],
  });
}

function playResult(url, extra) {
  const out = {
    parse: 0,
    url: url,
    header: { 'User-Agent': UA },
    format: 'audio/mpeg',
  };
  if (extra) {
    if (extra.lrc) out.lrc = extra.lrc;
    if (extra.pic) out.artwork = extra.pic;
  }
  if (!url) out.msg = '解析失败，请换源';
  return JSON.stringify(out);
}

async function play(flag, id) {
  let raw = id;
  if (Array.isArray(raw)) raw = raw.length ? raw[0] : '';
  raw = str(raw).trim();
  if (!raw || raw.indexOf('|') < 0) return playResult('');
  const parts = raw.split('|');
  let rid = parts[0];
  const pic = parts[1] || '';
  rid = rid.split('/').pop();
  if (!rid) return playResult('');
  const data = await getJson(HOST + '/api/kw.php?rid=' + encodeURIComponent(rid));
  const info = data && data.data ? data.data : {};
  if (String(data.code) === '200' && info.url) {
    return playResult(info.url, { lrc: info.lrc, pic: pic });
  }
  return playResult('');
}

async function search(wd, quick, pg) {
  const page = pageOf(pg);
  const keyword = str(wd).trim();
  if (!keyword) return JSON.stringify(pageResult([], page));
  const url = HOST + '/api/songs.php?type=search&keyword=' + encodeURIComponent(keyword);
  const list = listOf(await getJson(url));
  return JSON.stringify(pageResult(list, page));
}

/* --------------------------------- 导出 --------------------------------- */

export function __jsEvalReturn() {
  return { init, home, homeVod, category, detail, play, search };
}
