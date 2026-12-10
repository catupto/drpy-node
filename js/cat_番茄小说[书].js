const CHARSET_0 = ["体", "y", "十", "现", "快", "便", "话", "却", "月", "物", "水", "的", "放", "知", "爱", "万", "", "表", "风", "理", "O", "老", "也", "p", "常", "克", "平", "几", "最", "主", "她", "s", "将", "法", "情", "o", "光", "a", "我", "呢", "J", "员", "太", "每", "望", "受", "教", "w", "利", "军", "已", "U", "人", "如", "变", "得", "要", "少", "斯", "门", "电", "m", "男", "没", "A", "K", "国", "时", "中", "走", "么", "何", "口", "小", "向", "问", "轻", "T", "d", "神", "下", "间", "车", "f", "G", "度", "D", "又", "大", "面", "远", "就", "写", "j", "给", "通", "起", "实", "E", "", "它", "去", "S", "到", "道", "数", "吃", "们", "加", "P", "是", "无", "把", "事", "西", "多", "界", "", "发", "新", "外", "活", "解", "孩", "只", "作", "前", "Y", "尔", "经", "", "u", "心", "告", "父", "等", "Q", "民", "全", "这", "9", "果", "安", "", "i", "母", "8", "r", "说", "任", "先", "和", "地", "C", "张", "战", "场", "g", "像", "c", "q", "你", "使", "", "样", "总", "目", "x", "性", "处", "音", "头", "", "应", "乐", "关", "能", "花", "l", "当", "名", "手", "4", "重", "字", "声", "力", "友", "然", "生", "代", "内", "里", "本", "回", "真", "入", "师", "象", "", "0", "点", "R", "亲", "V", "种", "动", "英", "命", "Z", "h", "X", "做", "特", "边", "高", "有", "B", "为", "期", "自", "年", "马", "认", "出", "接", "至", "H", "正", "方", "感", "所", "明", "者", "稜", "F", "住", "学", "还", "分", "意", "更", "其", "n", "但", "比", "觉", "以", "由", "死", "家", "让", "失", "士", "L", "2", "I", "金", "叫", "身", "报", "听", "W", "再", "原", "山", "海", "白", "很", "见", "5", "直", "位", "第", "工", "个", "开", "岁", "好", "用", "都", "于", "可", "同", "3", "次", "四", "", "日", "信", "与", "女", "笑", "满", "并", "部", "什", "不", "从", "或", "机", "此", "", "了", "记", "三", "e", "些", "b", "N", "夫", "会", "才", "儿", "眼", "两", "美", "被", "一", "公", "来", "立", "z", "长", "对", "己", "看", "k", "许", "因", "相", "色", "后", "往", "打", "结", "格", "过", "世", "气", "7", "子", "条", "在", "书", "之", "定", "v", "拉", "成", "进", "带", "着", "东", "上", "想", "天", "他", "妈", "1", "文", "而", "路", "那", "别", "德", "6", "M", "t", "行", "候", "难"];
const CHARSET_1 = ["", "s", "", "作", "口", "在", "他", "能", "并", "B", "士", "4", "U", "克", "才", "正", "们", "字", "声", "高", "全", "尔", "活", "者", "动", "其", "主", "报", "多", "望", "放", "h", "w", "次", "年", "", "中", "3", "特", "于", "十", "入", "要", "男", "同", "G", "面", "分", "方", "K", "什", "再", "教", "本", "己", "结", "1", "等", "世", "N", "", "说", "g", "u", "期", "Z", "外", "美", "M", "行", "给", "9", "文", "将", "两", "许", "张", "友", "0", "英", "应", "向", "像", "此", "白", "安", "少", "何", "打", "气", "常", "定", "间", "花", "见", "孩", "它", "直", "风", "数", "使", "道", "第", "水", "已", "女", "山", "解", "d", "P", "的", "通", "关", "性", "叫", "儿", "L", "妈", "问", "回", "神", "来", "S", "", "四", "里", "前", "国", "些", "O", "v", "l", "A", "心", "平", "自", "无", "军", "光", "代", "是", "好", "却", "c", "得", "种", "就", "意", "先", "立", "z", "子", "过", "Y", "j", "表", "", "么", "所", "接", "了", "名", "金", "受", "J", "满", "眼", "没", "部", "那", "m", "每", "车", "度", "可", "R", "斯", "经", "现", "门", "明", "V", "如", "走", "命", "y", "6", "E", "战", "很", "上", "f", "月", "西", "7", "长", "夫", "想", "话", "变", "海", "机", "x", "到", "W", "一", "成", "生", "信", "笑", "但", "父", "开", "内", "东", "马", "日", "小", "而", "后", "带", "以", "三", "几", "为", "认", "X", "死", "员", "目", "位", "之", "学", "远", "人", "音", "呢", "我", "q", "乐", "象", "重", "对", "个", "被", "别", "F", "也", "书", "稜", "D", "写", "还", "因", "家", "发", "时", "i", "或", "住", "德", "当", "o", "I", "比", "觉", "然", "吃", "去", "公", "a", "老", "亲", "情", "体", "太", "b", "万", "C", "电", "理", "", "失", "力", "更", "拉", "物", "着", "原", "她", "工", "实", "色", "感", "记", "看", "出", "相", "路", "大", "你", "候", "2", "和", "", "与", "p", "样", "新", "只", "便", "最", "不", "进", "T", "r", "做", "格", "母", "总", "爱", "身", "师", "轻", "知", "往", "加", "从", "", "天", "e", "H", "", "听", "场", "由", "快", "边", "让", "把", "任", "8", "条", "头", "事", "至", "起", "点", "真", "手", "这", "难", "都", "界", "用", "法", "n", "处", "下", "又", "Q", "告", "地", "5", "k", "t", "岁", "有", "会", "果", "利", "民"];
const CHARSET_2 = ["D", "在", "主", "特", "家", "军", "然", "表", "场", "4", "要", "只", "v", "和", "?", "6", "别", "还", "g", "现", "儿", "岁", "?", "?", "此", "象", "月", "3", "出", "战", "工", "相", "o", "男", "直", "失", "世", "F", "都", "平", "文", "什", "V", "O", "将", "真", "T", "那", "当", "?", "会", "立", "些", "u", "是", "十", "张", "学", "气", "大", "爱", "两", "命", "全", "后", "东", "性", "通", "被", "1", "它", "乐", "接", "而", "感", "车", "山", "公", "了", "常", "以", "何", "可", "话", "先", "p", "i", "叫", "轻", "M", "士", "w", "着", "变", "尔", "快", "l", "个", "说", "少", "色", "里", "安", "花", "远", "7", "难", "师", "放", "t", "报", "认", "面", "道", "S", "?", "克", "地", "度", "I", "好", "机", "U", "民", "写", "把", "万", "同", "水", "新", "没", "书", "电", "吃", "像", "斯", "5", "为", "y", "白", "几", "日", "教", "看", "但", "第", "加", "候", "作", "上", "拉", "住", "有", "法", "r", "事", "应", "位", "利", "你", "声", "身", "国", "问", "马", "女", "他", "Y", "比", "父", "x", "A", "H", "N", "s", "X", "边", "美", "对", "所", "金", "活", "回", "意", "到", "z", "从", "j", "知", "又", "内", "因", "点", "Q", "三", "定", "8", "R", "b", "正", "或", "夫", "向", "德", "听", "更", "?", "得", "告", "并", "本", "q", "过", "记", "L", "让", "打", "f", "人", "就", "者", "去", "原", "满", "体", "做", "经", "K", "走", "如", "孩", "c", "G", "给", "使", "物", "?", "最", "笑", "部", "?", "员", "等", "受", "k", "行", "一", "条", "果", "动", "光", "门", "头", "见", "往", "自", "解", "成", "处", "天", "能", "于", "名", "其", "发", "总", "母", "的", "死", "手", "入", "路", "进", "心", "来", "h", "时", "力", "多", "开", "已", "许", "d", "至", "由", "很", "界", "n", "小", "与", "Z", "想", "代", "么", "分", "生", "口", "再", "妈", "望", "次", "西", "风", "种", "带", "J", "?", "实", "情", "才", "这", "?", "E", "我", "神", "格", "长", "觉", "间", "年", "眼", "无", "不", "亲", "关", "结", "0", "友", "信", "下", "却", "重", "己", "老", "2", "音", "字", "m", "呢", "明", "之", "前", "高", "P", "B", "目", "太", "e", "9", "起", "稜", "她", "也", "W", "用", "方", "子", "英", "每", "理", "便", "四", "数", "期", "中", "C", "外", "样", "a", "海", "们", "任"];
/*
 * 猫源（App 端 cat 源 / QuickJS 契约）——由 /home/spider/py/番茄小说[书].py 转换
 * 站点：番茄小说 https://fanqienovel.com
 * 类型：小说阅读（[书]），play() 返回 novel:// 协议
 *
 * 契约要点：
 *  1) 六个路由全部返回 JSON 字符串，不是对象。
 *  2) 无 Web API：URL/MD5 全部纯 JS 实现；番茄正文用 CHARSET_0/1/2 混淆表解码（纯 JS 复刻 escape/unescape）。
 *  3) play 返回 novel://{title,content}。
 *  4) 播放头只给 User-Agent，不给 Referer。
 *  5) 官方搜索接口当前返回 0 字节 → 搜索走「本地书库索引兜底」。
 */

const FQ_HOST = 'https://fanqienovel.com';
const FQ_API = FQ_HOST + '/api/author/library/book_list/v0/';
const SEARCH_API = FQ_HOST + '/api/author/search/search_book/v1/';
const HOME_API = FQ_HOST + '/api/author/book/category_list/v0/';
const COVER_DOMAIN = 'https://p6-novel.byteimg.com/large/';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36';
const TIMEOUT = 20000;
const PAGE_LIMIT = 18;

const HEADERS = {
  'User-Agent': UA,
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'zh-CN,zh;q=0.9',
  Referer: FQ_HOST + '/',
};

/* ========================== 混淆文本解码 ========================== */

function hex2(n) { let s = n.toString(16).toUpperCase(); while (s.length < 2) s = '0' + s; return s; }
function hex4(n) { let s = n.toString(16).toUpperCase(); while (s.length < 4) s = '0' + s; return s; }

function jsEscape(s) {
  const src = String(s == null ? '' : s);
  let out = '';
  for (let i = 0; i < src.length; i++) {
    const ch = src.charAt(i);
    const code = src.charCodeAt(i);
    if (code < 128) {
      if (ch === ' ' || ch === '@' || ch === '*' || ch === '/' || ch === '+' || ch === '=') out += '%' + hex2(code);
      else out += ch;
    } else {
      out += '%u' + hex4(code);
    }
  }
  return out;
}

function jsUnescape(s) {
  return String(s)
    .replace(/%u([0-9A-Fa-f]{4})/g, function (m, h) { return String.fromCharCode(parseInt(h, 16)); })
    .replace(/%([0-9A-Fa-f]{2})/g, function (m, h) { return String.fromCharCode(parseInt(h, 16)); });
}

function decodeText(text, type) {
  if (!text) return '';
  const charset = type === 0 ? CHARSET_0 : (type === 1 ? CHARSET_1 : CHARSET_2);
  let escaped = jsEscape(text);
  escaped = escaped.replace(/%uE([0-9A-Fa-f]{3})/gi, function (m, hex) {
    const idx = parseInt(hex, 16) - 1000;
    if (idx >= 0 && idx < charset.length) return charset[idx];
    return m;
  });
  return jsUnescape(escaped);
}

/* ========================== 基础工具 ========================== */

function str(v) { return v === null || v === undefined ? '' : String(v); }
function num(v, fb) { const n = Number(v); return Number.isFinite(n) ? n : (fb || 0); }
function pageOf(v) { const n = num(v, 1); return n > 0 ? n : 1; }

async function httpGet(url, headers, tries) {
  const h = headers || HEADERS;
  const t = tries || 2;
  for (let i = 0; i < t; i++) {
    try {
      const resp = await req(url, { method: 'GET', headers: h, timeout: TIMEOUT });
      if (resp && typeof resp.content === 'string' && resp.content.length) return resp.content;
    } catch (e) {}
    if (i < t - 1) await new Promise((r) => setTimeout(r, 400));
  }
  return '';
}

async function getJson(url) {
  const raw = await httpGet(url, HEADERS, 2);
  if (!raw) return {};
  try { return JSON.parse(raw.replace(/^﻿/, '')); } catch (e) { return {}; }
}

// 从 HTML 里抠出 window.__INITIAL_STATE__ 的 JSON（按括号配平，比 rfind('};') 稳）
function extractInitialState(html) {
  const marker = 'window.__INITIAL_STATE__=';
  const at = html.indexOf(marker);
  if (at < 0) return null;
  let i = html.indexOf('{', at + marker.length);
  if (i < 0) return null;
  let depth = 0;
  let inStr = false;
  let quote = '';
  let esc = false;
  for (let j = i; j < html.length; j++) {
    const ch = html.charAt(j);
    if (esc) { esc = false; continue; }
    if (inStr) {
      if (ch === '\\') esc = true;
      else if (ch === quote) inStr = false;
      continue;
    }
    if (ch === '"' || ch === "'") { inStr = true; quote = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        let raw = html.slice(i, j + 1);
        raw = raw.replace(/:undefined/g, ':"undefined"');
        try { return JSON.parse(raw); } catch (e) { return null; }
      }
    }
  }
  return null;
}

/* ========================== 数据映射 ========================== */

function coverOf(thumb) {
  const t = str(thumb).trim();
  if (!t) return '';
  if (t.indexOf('http') === 0) return t;
  return COVER_DOMAIN + t.replace(/^\/+/, '');
}

function book2vod(it) {
  const bookId = str(it.book_id || it.item_id || it.id);
  return {
    title: decodeText(it.book_name || it.title || '', 0),
    author: decodeText(it.author || '', 0),
    abstract: decodeText(it.abstract || it.book_abstract || '', 0),
    pic: coverOf(it.thumb_uri || it.thumb_url || it.cover),
    url: bookId ? FQ_HOST + '/page/' + bookId : '',
    bookId: bookId,
  };
}

function vodOf(book) {
  return {
    vod_id: book.url,
    vod_name: book.title,
    vod_pic: book.pic,
    vod_remarks: book.author,
    vod_content: book.abstract,
  };
}

async function bookList(params) {
  let qs = '';
  const keys = Object.keys(params);
  for (let i = 0; i < keys.length; i++) {
    qs += (i ? '&' : '') + encodeURIComponent(keys[i]) + '=' + encodeURIComponent(str(params[keys[i]]));
  }
  const data = await getJson(FQ_API + '?' + qs);
  const list = (data.data || {}).book_list || [];
  const out = [];
  for (let i = 0; i < list.length; i++) out.push(book2vod(list[i]));
  return out;
}

function pageResult(list, page) {
  return {
    list: list,
    page: page,
    pagecount: Math.max(page, 50),
    limit: PAGE_LIMIT,
    total: 99999,
  };
}

/* ========================== 六个路由 ========================== */

let LABEL_CID = {};

function init(cfg) { return true; }

async function home(filter) {
  const raw = await httpGet(HOME_API, HEADERS, 2);
  let data = {};
  if (raw) { try { data = JSON.parse(raw.replace(/^﻿/, '')); } catch (e) { data = {}; } }
  const list = data.data || [];
  const classes = [];
  const filters = {};
  LABEL_CID = {};
  const seenLabel = {};
  for (let i = 0; i < list.length; i++) {
    const d = list[i] || {};
    const label = str(d.label);
    const name = str(d.name);
    const cid = str(d.category_id);
    if (!label || !name || !cid) continue;
    if (!seenLabel[label]) {
      seenLabel[label] = { titles: [], urls: [] };
      LABEL_CID[label] = cid;
      classes.push({ type_id: label, type_name: label });
      filters[label] = [];
    }
    seenLabel[label].titles.push(name);
    seenLabel[label].urls.push(cid);
  }
  for (const label in seenLabel) {
    if (!Object.prototype.hasOwnProperty.call(seenLabel, label)) continue;
    const g = seenLabel[label];
    const values = [];
    for (let i = 0; i < g.titles.length; i++) values.push({ n: g.titles[i], v: g.urls[i] });
    filters[label] = [{ key: '筛选', name: '筛选', value: values }];
  }
  classes.unshift({ type_id: '-1', type_name: '全部' });
  if (!classes.length) {
    classes.push({ type_id: '-1', type_name: '全部' });
    filters['-1'] = [];
  }
  return JSON.stringify({ class: classes, filters: filters });
}

async function homeVod() {
  const list = await bookList({
    page_count: 18, page_index: 0, gender: -1, category_id: -1,
    creation_status: -1, word_count: -1, book_type: -1, sort: 1,
  });
  const out = [];
  for (let i = 0; i < list.length; i++) out.push(vodOf(list[i]));
  return JSON.stringify({ list: out });
}

async function category(tid, pg, filter, extend) {
  const page = pageOf(pg);
  const id = str(tid);
  let categoryId = '-1';
  if (id === '-1') categoryId = '-1';
  else if (LABEL_CID[id]) categoryId = LABEL_CID[id];
  else if (/^\d+$/.test(id)) categoryId = id;

  const params = {
    page_count: 18, page_index: page - 1, gender: 1, category_id: categoryId,
    creation_status: -1, word_count: -1, book_type: -1, sort: 0,
  };
  if (extend && typeof extend === 'object') {
    const pick = str(extend['筛选']);
    if (pick && pick !== '-1' && pick !== 'a') params.category_id = pick;
    const keys = ['gender', 'creation_status', 'word_count', 'book_type', 'sort'];
    for (let i = 0; i < keys.length; i++) {
      const v = str(extend[keys[i]]);
      if (v && v !== '-1' && v !== 'a') params[keys[i]] = v;
    }
  }
  const books = await bookList(params);
  const out = [];
  for (let i = 0; i < books.length; i++) out.push(vodOf(books[i]));
  return JSON.stringify(pageResult(out, page));
}

async function detail(id) {
  let raw = id;
  if (Array.isArray(raw)) raw = raw.length ? raw[0] : '';
  raw = str(raw).trim();
  if (!raw) return JSON.stringify({ list: [] });
  const html = await httpGet(raw, HEADERS, 2);
  if (!html) {
    return JSON.stringify({ list: [{ vod_id: raw, vod_name: '获取详情失败', vod_pic: '', vod_content: '请求失败：' + raw, vod_play_from: '', vod_play_url: '' }] });
  }
  const state = extractInitialState(html);
  const info = state && state.page ? state.page : null;
  if (!info) {
    return JSON.stringify({ list: [{ vod_id: raw, vod_name: '解析失败', vod_pic: '', vod_content: '页面结构可能已改版', vod_play_from: '', vod_play_url: '' }] });
  }
  const volumes = info.chapterListWithVolume || [];
  const eps = [];
  for (let i = 0; i < volumes.length; i++) {
    const vol = volumes[i] || [];
    for (let j = 0; j < vol.length; j++) {
      const ch = vol[j] || {};
      const itemId = str(ch.itemId);
      const title = str(ch.title).replace(/[|#$]/g, ' ').trim();
      if (itemId) eps.push(title + '$' + itemId + '@' + title);
    }
  }
  return JSON.stringify({
    list: [{
      vod_id: raw,
      vod_name: str(info.bookName),
      vod_pic: coverOf(info.thumbUri),
      vod_content: str(info.abstract),
      vod_remarks: str(info.lastChapterTitle),
      vod_actor: str(info.author),
      vod_director: str(info.author),
      vod_play_from: '番茄小说',
      vod_play_url: eps.join('#'),
    }],
  });
}

async function search(wd, quick, pg) {
  const page = pageOf(pg);
  const keyword = str(wd).trim();
  if (!keyword) return JSON.stringify(pageResult([], page));

  // 1) 官方搜索接口（目前站点会返回 0 字节，失败则走兜底）
  try {
    const url = SEARCH_API + '?filter=127,127,127,127&page_count=18&page_index=' + ((page - 1) * 18) + '&query=' + encodeURIComponent(keyword);
    const raw = await httpGet(url, HEADERS, 1);
    if (raw) {
      const data = JSON.parse(raw);
      const books = (data.data || {}).search_book_list || (data.data || {}).book_list || [];
      const out = [];
      for (let i = 0; i < books.length; i++) out.push(vodOf(book2vod(books[i])));
      if (out.length) return JSON.stringify(pageResult(out, page));
    }
  } catch (e) {}

  // 2) 兜底：本地书库索引（拉几页书库在本地匹配书名/作者）
  const found = [];
  const seen = {};
  for (let sort = 0; sort < 3 && found.length < 20; sort++) {
    for (let p = 0; p < 3 && found.length < 20; p++) {
      const books = await bookList({
        page_count: 18, page_index: p, gender: -1, category_id: -1,
        creation_status: -1, word_count: -1, book_type: -1, sort: sort,
      });
      if (!books.length) break;
      for (let i = 0; i < books.length; i++) {
        const b = books[i];
        if (!b.bookId || seen[b.bookId]) continue;
        if (b.title.indexOf(keyword) >= 0 || b.author.indexOf(keyword) >= 0) {
          seen[b.bookId] = 1;
          found.push(vodOf(b));
          if (found.length >= 20) break;
        }
      }
    }
  }
  return JSON.stringify(pageResult(found, page));
}

function novelResult(title, content) {
  const payload = JSON.stringify({ title: title || '正文', content: content || '' });
  return JSON.stringify({ parse: 0, url: 'novel://' + payload, header: { 'User-Agent': UA } });
}

async function play(flag, id) {
  let raw = id;
  if (Array.isArray(raw)) raw = raw.length ? raw[0] : '';
  raw = str(raw).trim();
  if (!raw || raw.indexOf('@') < 0) return novelResult('', '缺少播放参数');
  const arr = raw.split('@');
  const first = arr[0];
  let title = arr.length > 1 ? arr[1] : '';
  const itemId = first.indexOf('$') >= 0 ? first.split('$', 2)[1] : first;
  if (!itemId) return novelResult('', '缺少章节 id');
  const url = FQ_HOST + '/reader/' + itemId + '?enter_from=reader';
  const html = await httpGet(url, HEADERS, 2);
  if (!html) return novelResult('', '章节请求失败');
  const state = extractInitialState(html);
  const chapter = state && state.reader ? state.reader.chapterData : null;
  if (!chapter || !chapter.content) return novelResult('', '章节内容为空');
  let content = decodeText(chapter.content, 2);
  content = content.replace(/<\/p>/g, '\n').replace(/<br\s*\/?>/g, '\n').replace(/<[^>]*>/g, '');
  title = str(chapter.title) || title;
  return novelResult(title, content);
}

/* --------------------------------- 导出 --------------------------------- */

export function __jsEvalReturn() {
  return { init, home, homeVod, category, detail, play, search };
}
