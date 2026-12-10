// 荐片 -> App 端 cat 源
// API: https://api.ztcgi.com (纯 JSON，无需签名)
var HOST = 'https://api.ztcgi.com';
var UA = 'Mozilla/5.0 (Linux; Android 9; V2196A Build/PQ3A.190705.08211809; wv) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.114 Mobile Safari/537.36;webank/h5face;webank/1.0;netType:NETWORK_WIFI;appVersion:416;packageName=com.jp3.xg3';
// 图片域名：官方 H5 内置域名轮换表中的可用项
// （原 static.ztcuc.com / img.jianpian.com 已停止解析；static.szqng.com 返回 403）
// 注意：App 的 req() 是同步阻塞的，这里不能做联网探测，否则会卡住整个源
var IMGHOST = 'https://img.shanhuixiu.com';

function apiHeaders() {
  return {
    'User-Agent': UA,
    'Accept': 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9',
    'Referer': HOST
  };
}
function fixPic(pic) {
  if (!pic) return '';
  var p = String(pic);
  if (p.indexOf('//') === 0) return 'https:' + p;
  if (p.charAt(0) === '/') return IMGHOST + p;
  return p;
}
// 播放域名修复：官方把蓝光/VIP 线路地址下发到 mv.gzlcl.com，
// 该域名（EdgeOne 站点）当前 TLS 证书域名不匹配 / 直接返回 418，无法播放；
// 同一播放路径挂载在 api.ztcgi.com 上可正常返回 m3u8 与分片。
// 只重写协议+主机，路径/查询原样保留；非该域名的地址一律不动。
var BAD_PLAY_HOST_RE = /^(https?:\/\/)mv\.gzlcl\.com(?=[\/?#]|$)/i;
var GOOD_PLAY_HOST = 'api.ztcgi.com';
function fixPlayUrl(u) {
  if (!u) return '';
  var s = String(u);
  if (BAD_PLAY_HOST_RE.test(s)) {
    return s.replace(BAD_PLAY_HOST_RE, '$1' + GOOD_PLAY_HOST);
  }
  return s;
}
async function getJson(path) {
  try {
    var r = await req(HOST + path, { method: 'get', headers: apiHeaders(), timeout: 20000 });
    if (!r || !r.content) return null;
    return JSON.parse(r.content);
  } catch (e) { return null; }
}

/* ---------------- 路由 ---------------- */
function init(extend) {
  return '';
}

async function home(filter) {
  var filterItem = [
    { key: 'cateId', name: '分类', value: [
      { v: '1', n: '剧情' }, { v: '2', n: '爱情' }, { v: '3', n: '动画' }, { v: '4', n: '喜剧' },
      { v: '5', n: '战争' }, { v: '6', n: '歌舞' }, { v: '7', n: '古装' }, { v: '8', n: '奇幻' },
      { v: '9', n: '冒险' }, { v: '10', n: '动作' }, { v: '11', n: '科幻' }, { v: '12', n: '悬疑' },
      { v: '13', n: '犯罪' }, { v: '14', n: '家庭' }, { v: '15', n: '传记' }, { v: '16', n: '运动' },
      { v: '18', n: '惊悚' }, { v: '20', n: '短片' }, { v: '21', n: '历史' }, { v: '22', n: '音乐' },
      { v: '23', n: '西部' }, { v: '24', n: '武侠' }, { v: '25', n: '恐怖' }
    ] },
    { key: 'area', name: '地区', value: [
      { v: '1', n: '国产' }, { v: '3', n: '中国香港' }, { v: '6', n: '中国台湾' },
      { v: '5', n: '美国' }, { v: '18', n: '韩国' }, { v: '2', n: '日本' }
    ] },
    { key: 'year', name: '年代', value: [
      { v: '107', n: '2025' }, { v: '119', n: '2024' }, { v: '153', n: '2023' },
      { v: '101', n: '2022' }, { v: '118', n: '2021' }, { v: '16', n: '2020' },
      { v: '7', n: '2019' }, { v: '22', n: '2016' }, { v: '2015', n: '2015以前' }
    ] },
    { key: 'sort', name: '排序', value: [
      { v: 'update', n: '最新' }, { v: 'hot', n: '最热' }, { v: 'rating', n: '评分' }
    ] }
  ];
  var filters = { '1': filterItem, '2': filterItem, '3': filterItem, '4': filterItem };
  return JSON.stringify({
    class: [
      { type_id: '2', type_name: '电视剧' },
      { type_id: '1', type_name: '电影' },
      { type_id: '3', type_name: '动漫' },
      { type_id: '4', type_name: '综艺' }
    ],
    filters: filters
  });
}

async function homeVod() {
  var d = await getJson('/api/slide/list?pos_id=88');
  var list = [];
  if (d && d.data) {
    for (var i = 0; i < d.data.length; i++) {
      var it = d.data[i] || {};
      list.push({
        vod_id: String(it.jump_id == null ? '' : it.jump_id),
        vod_name: it.title || '',
        vod_pic: fixPic(it.thumbnail),
        vod_remarks: ''
      });
    }
  }
  return JSON.stringify({ list: list });
}

async function category(tid, pg, filter, extend) {
  var page = String(pg || 1);
  var e = extend || {};
  var path = '/api/crumb/list?fcate_pid=' + encodeURIComponent(String(tid)) +
    '&category_id=&area=' + encodeURIComponent(String(e.area || '')) +
    '&year=' + encodeURIComponent(String(e.year || '')) +
    '&type=' + encodeURIComponent(String(e.cateId || '')) +
    '&sort=' + encodeURIComponent(String(e.sort || '')) +
    '&page=' + encodeURIComponent(page);
  var d = await getJson(path);
  var list = [];
  if (d && d.data) {
    for (var i = 0; i < d.data.length; i++) {
      var it = d.data[i] || {};
      list.push({
        vod_id: String(it.id == null ? '' : it.id),
        vod_name: it.title || '',
        vod_pic: fixPic(it.path),
        vod_remarks: it.mask || ''
      });
    }
  }
  return JSON.stringify({ list: list, page: parseInt(page, 10) || 1, pagecount: 9999, limit: 20, total: 999999 });
}

async function search(key, quick, pg) {
  var path = '/api/v2/search/videoV2?key=' + encodeURIComponent(String(key == null ? '' : key)) +
    '&category_id=88&page=1&pageSize=20';
  var d = await getJson(path);
  var list = [];
  if (d && d.data) {
    for (var i = 0; i < d.data.length; i++) {
      var it = d.data[i] || {};
      list.push({
        vod_id: String(it.id == null ? '' : it.id),
        vod_name: it.title || '',
        vod_pic: fixPic(it.thumbnail),
        vod_remarks: it.mask || ''
      });
    }
  }
  return JSON.stringify({ list: list, page: 1, total: list.length });
}

async function detail(id) {
  var vid = Array.isArray(id) ? (id[0] || '') : String(id == null ? '' : id);
  var d = await getJson('/api/video/detailv2?id=' + encodeURIComponent(vid));
  if (!d || !d.data) return JSON.stringify({ list: [] });
  var v = d.data;
  var from = [], urls = [];
  var sl = v.source_list_source || [];
  for (var i = 0; i < sl.length; i++) {
    var s = sl[i] || {};
    var name = String(s.name || '');
    from.push(name.replace('常规线路', '边下边播'));
    var eps = s.source_list || [];
    var arr = [];
    for (var j = 0; j < eps.length; j++) {
      var e = eps[j] || {};
      arr.push((e.source_name || ('第' + (j + 1) + '集')) + '$' + fixPlayUrl(e.url));
    }
    urls.push(arr.join('#'));
  }
  // 线路排序：蓝光线路最前，VIP线路紧随其后，其余保持原顺序
  var order = [];   // 优先级：0=蓝光 1=vip 2=其它
  for (var oi = 0; oi < from.length; oi++) {
    var low = String(from[oi] || '').toLowerCase();
    var pr = low.indexOf('蓝光') >= 0 ? 0 : (low.indexOf('vip') >= 0 ? 1 : 2);
    order.push({ i: oi, p: pr });
  }
  order.sort(function (a, b) { return a.p - b.p || a.i - b.i; });
  var of = [], ou = [];
  for (var oj = 0; oj < order.length; oj++) { of.push(from[order[oj].i]); ou.push(urls[order[oj].i]); }
  from = of; urls = ou;

  var vod = {
    vod_id: String(v.id == null ? vid : v.id),
    vod_name: v.title || '',
    vod_year: v.year || '',
    vod_area: v.area || '',
    vod_remarks: v.mask || '',
    vod_content: v.description || '',
    vod_pic: fixPic(v.thumbnail),
    vod_play_from: from.join('$$$'),
    vod_play_url: urls.join('$$$')
  };
  return JSON.stringify({ list: [vod] });
}

async function play(flag, id, vipFlags) {
  var url = String(id == null ? '' : id);
  if (!url) return JSON.stringify({ parse: 0, url: '', header: {} });
  // 播放头只给 UA（规则：跨域跳转带 Referer 会被部分 CDN 判盗链 403）
  var header = { 'User-Agent': UA };
  var direct = /\.m3u8(\?|$)/i.test(url) || /\.mp4(\?|$)/i.test(url);
  return JSON.stringify({
    parse: direct ? 0 : 1,
    url: url,
    header: header,
    format: /\.m3u8/i.test(url) ? 'application/vnd.apple.mpegurl' : ''
  });
}

export function __jsEvalReturn() {
  return { init: init, home: home, homeVod: homeVod, category: category, detail: detail, play: play, search: search };
}
