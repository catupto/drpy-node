/*!
 * 红果短剧 · 猫源（App 端 cat 源 / QuickJS 契约）
 * 版本：v2.0.0（全量重写版）
 *
 * 数据全部来自自建代理：
 *   http://[2408:8266:725:7bf0:be24:11ff:fef3:a48f]:8787
 * 代理负责官方取址、CENC 解密、多清晰度转码、下一集解密缓存；本文件只做
 * “把代理的数据整理成 App 能用的结构”。
 *
 * 契约硬规则（踩过坑的都在这）：
 *   1. 入口必须是 export function __jsEvalReturn() -> {init,home,homeVod,category,detail,play,search}
 *   2. 每个路由都要返回 JSON 字符串，不能返回对象
 *   3. QuickJS 没有 URL / URLSearchParams / fetch / Buffer 等 Web API，URL 全部手工拼
 *   4. play 成功时绝不能带 msg：App 的 Result.hasMsg() 会把“成功 URL + 非空 msg”判成失败
 *   5. 播放头只给 User-Agent，不要给 Referer（部分 CDN 302 后会判盗链 403）
 *
 * 清晰度设计（v2.0.0 重写重点）：
 *   - 每条清晰度线直接对应一个固定地址，**不依赖任何清晰度探测**：
 *       自动（最高） -> /api/tc/{集}/auto/index.m3u8   （服务端自动挑最高档）
 *       1080P        -> /api/tc/{集}/1080p/index.m3u8
 *       720P         -> /api/tc/{集}/720p/index.m3u8
 *       540P / 480P / 360P 同理
 *       360P 兼容    -> /api/stream/{集}?q=compat      （H.264 明文直链，不转码）
 *       原画         -> /api/stream/{集}?q=auto        （官方原片，服务端解密）
 *   - 旧版把清晰度绑在“该集的探测结果”上：探测一旦失败（上游限流），所选档位会
 *     静默回退到 auto＝1080P，表现为“每个分辨率选项都是 1080P”。v2.0.0 彻底去掉该依赖。
 *   - 清晰度优先按“线路名”解析（App 切线路时可能仍带旧线路的剧集 id）。
 *   - 任何回退只允许往低走，绝不偷偷升级成 1080P。
 */

/* ============================ 常量 ============================ */

const VERSION = 'v3.0.0';
// 兜底代理地址（App 没传 ext.proxy 时才用）。
// 可以写多个，用逗号分隔：按顺序择优，内网 IPv4 会自动优先，公网优先 IPv6，最后域名。
const PROXY_DEFAULT = 'http://gg.catup.dynv6.net:8787,https://ca.loven.indevs.in';
const SOURCE_DEFAULT = 'hongguo';
const TOKEN_DEFAULT = '123456789';
// 内网地址（在局域网时自动优先）。
const LAN_DEFAULT = 'http://192.168.1.6:8787';
const UA = 'Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Mobile Safari/537.36';
const MIME_HLS = 'application/vnd.apple.mpegurl';
const MIME_MP4 = 'video/mp4';
const TIMEOUT_API = 20000;
const TIMEOUT_PLAY = 30000;
const TIMEOUT_MEDIA = 45000;
// play() 里等清单的最长时间：超过就先把地址交给播放器，别让 App 卡住。
const PROBE_TIMEOUT = 6000;
// 换线时的探活上限：短一点，多试几条线也不至于让用户等太久。
const PROBE_FALLBACK = 3500;
// 剧集 id 里的清晰度标记分隔符（App 只要求 id 里不含 $ 和 #）。
const QUALITY_SEP = '@@';
// 服务端转码档（官方 video_model 的 tier key）。
const HLS_TIERS = ['1080p', '720p', '540p', '480p', '360p'];

/* ============================ 运行期状态 ============================ */

let proxyBases = defaultBases();
// 内网地址（局域网内自动优先，走有线/WiFi 最快，也省流量）。
let lanBases = [];
// 代理地址择优状态：局域网优先内网 IPv4，外网优先公网 IPv6，IPv6 不通再用域名。
let baseChoice = { resolved: false, pending: null };
// 探活地址的超时（毫秒）：只用来挑地址，不参与业务请求。
// 域名若走 Cloudflare 反代，冷握手可能 3~4 秒，所以留够。
const PROBE_BASE_TIMEOUT = 4000;
// 问服务端 /api/discover 的超时（毫秒）。
const DISCOVER_TIMEOUT = 4000;
// 地址择优最多阻塞业务请求这么久，超时就先用当前地址继续（后台仍在择优）。
const BASE_RESOLVE_WAIT = 3500;
// 内网地址探活超时（毫秒）：内网要么秒通，要么根本不通，给短一点免得拖慢外网访问。
const LAN_PROBE_TIMEOUT = 1500;
// 公网地址探活：第一轮 4 秒，还都不通就给第二轮 12 秒
// （域名若走 Cloudflare 反代，TLS 握手可能 5~14 秒，必须给够）。
const WAN_PROBE_TIMEOUT = 4000;
const WAN_PROBE_TIMEOUT_LONG = 12000;
// 默认访问口令：App 会在 init 时用站点 ext 覆盖；这里留默认值，
// 保证没走 init（或 ext 缺字段）时也能直接用，不会 401 TOKEN_REQUIRED。
let accessToken = TOKEN_DEFAULT;
let sourceId = SOURCE_DEFAULT;
// 剧集顺序缓存：seriesId -> { 当前集id: 下一集id }，用于下一集预加载。
let episodeOrders = [];
// 档位/编码元数据缓存：seriesId -> { tier: {codec,height,transcode,url} }
// 每部剧的档位编码都不一样（实测：有的剧 720p/540p/480p/360p 全是 VVC，有的全 HEVC），
// 所以必须逐剧记，按剧决定该档走直连还是转码。
let qualityMeta = {};
// 集 -> 剧 的映射：play() 只拿到集 id，要反查这部剧的档位编码。
let episodeSeries = {};
// 下一集预热状态（全局单飞，任何时刻最多一个预热任务）。
let preloadBusy = false;
let preloadPending = null;
const preloadSeen = {};

/* ============================ 基础工具 ============================ */

function text(value) {
  if (value === undefined || value === null) return '';
  return String(value);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function trimBase(value) {
  let out = text(value).trim();
  while (out.length > 1 && out.charAt(out.length - 1) === '/') out = out.slice(0, -1);
  return out;
}

function encodeValue(value) {
  return encodeURIComponent(text(value));
}

function appendQuery(url, key, value) {
  const separator = String(url).indexOf('?') >= 0 ? '&' : '?';
  return url + separator + encodeValue(key) + '=' + encodeValue(value);
}

/** 取 base 的主机部分（纯字符串处理，QuickJS 没有 URL API）。 */
function baseHost(base) {
  let s = text(base).trim();
  const p = s.indexOf('://');
  if (p >= 0) s = s.slice(p + 3);
  s = s.split('/')[0];
  if (s.charAt(0) === '[') {
    const e = s.indexOf(']');
    return e > 0 ? s.slice(0, e + 1) : s;
  }
  const c = s.indexOf(':');
  return c > 0 ? s.slice(0, c) : s;
}

/** 是否内网 IPv4（192.168/10/172.16-31/169.254）。 */
function isLanIpv4(base) {
  const h = baseHost(base);
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return false;
  const p = h.split('.');
  const a = Number(p[0]);
  const b = Number(p[1]);
  if (a === 192 && b === 168) return true;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

/** 当前选中的代理地址。 */
/** 把兜底地址常量解析成地址列表（支持逗号/换行/竖线分隔的多个地址）。 */
function defaultBases() {
  const out = [];
  const parts = String(PROXY_DEFAULT).split(/[,\n|]/);
  for (let i = 0; i < parts.length; i++) {
    const b = trimBase(parts[i]);
    if (b && out.indexOf(b) < 0) out.push(b);
  }
  return out.length ? out : ['http://127.0.0.1:8787'];
}

function currentBase() {
  return trimBase(proxyBases[0] || defaultBases()[0]);
}

/** 把代理返回的相对地址补成绝对地址（纯字符串拼接，不用 URL API）。 */
function absolute(path) {
  const raw = text(path).trim();
  if (!raw) return '';
  if (raw.indexOf('http://') === 0 || raw.indexOf('https://') === 0) return raw;
  const base = currentBase();
  return raw.charAt(0) === '/' ? base + raw : base + '/' + raw;
}

/**
 * 给播放地址补上访问口令。服务端要求 /api/* 带 at=口令（或 Authorization 头），
 * 少了它会直接 401 TOKEN_REQUIRED，表现为“所有清晰度都播不了”。
 */
function withToken(url) {
  let out = text(url);
  if (!out) return out;
  if (accessToken && out.indexOf('at=') < 0) out = appendQuery(out, 'at', accessToken);
  return out;
}

function safeJson(raw, fallback) {
  try {
    const parsed = JSON.parse(text(raw));
    return parsed === undefined || parsed === null ? fallback : parsed;
  } catch (e) {
    return fallback;
  }
}

function pageNumber(value) {
  const num = Number.parseInt(text(value), 10);
  return Number.isFinite(num) && num > 0 ? num : 1;
}

function configValue(obj, keys) {
  for (let i = 0; i < keys.length; i++) {
    const value = obj[keys[i]];
    if (value !== undefined && value !== null && text(value) !== '') return value;
  }
  return '';
}

/**
 * 解析站点 ext。WebHTV 可能传 {stype,skey,ext} 包装对象，也可能直接传原始 ext；
 * 原始 ext 既可能是对象也可能是 JSON 字符串（App 配置里的 ext 是字符串）。
 */
function parseConfigObject(value) {
  if (value && typeof value === 'object') return value;
  const raw = text(value).trim();
  if (!raw) return {};
  if (raw.charAt(0) === '{') return safeJson(raw, {});
  const parts = raw.split('|');
  const cfg = { proxy: trimBase(parts[0]) };
  if (parts.length > 1) cfg.token = parts.slice(1).join('|').trim();
  return cfg;
}

function applyConfig(value) {
  const cfg = parseConfigObject(value);
  let raw = configValue(cfg, ['proxy', 'base', 'url', 'host', 'server', 'api']);
  if (!raw) raw = PROXY_DEFAULT;   // 逗号分隔的多个地址，下面会拆开
  const bases = [];
  const parts = String(raw).split(/[,\n|]/);
  for (let i = 0; i < parts.length; i++) {
    const base = trimBase(parts[i]);
    if (base && bases.indexOf(base) < 0) bases.push(base);
  }
  proxyBases = bases.length ? bases : defaultBases();
  // IPv4 地址排在 IPv6 之后、域名之前（ext 里写 ipv4 / ipv4_addr 即可）。
  const ipv4Raw = text(configValue(cfg, ['ipv4', 'ipv4_addr', 'ipv4_address', 'ipv4s'])).trim();
  if (ipv4Raw) {
    const ipv4Parts = String(ipv4Raw).split(/[,\n|]/);
    for (let i = 0; i < ipv4Parts.length; i++) {
      const base = trimBase(ipv4Parts[i]);
      if (base && proxyBases.indexOf(base) < 0) proxyBases.push(base);
    }
  }
  // 域名放最后：IPv6 和 IPv4 都不通时的兜底（ext 里写 domain / domains 即可）。
  const domainRaw = text(configValue(cfg, ['domain', 'domains', 'domain_base', 'fallback_domain'])).trim();
  if (domainRaw) {
    const domainParts = String(domainRaw).split(/[,\n|]/);
    for (let i = 0; i < domainParts.length; i++) {
      const base = trimBase(domainParts[i]);
      if (base && proxyBases.indexOf(base) < 0) proxyBases.push(base);
    }
  }
  // 内网地址：在局域网里自动优先（ext 里写 lan / lan_addr；不写用内置默认）。
  const lanRaw = text(configValue(cfg, ['lan', 'lan_addr', 'lan_address', 'lan_ip'])).trim();
  lanBases = [];
  const lanParts = String(lanRaw || LAN_DEFAULT).split(/[,\n|]/);
  for (let i = 0; i < lanParts.length; i++) {
    const base = trimBase(lanParts[i]);
    if (base && lanBases.indexOf(base) < 0) lanBases.push(base);
  }
  accessToken = text(configValue(cfg, ['token', 'at', 'access_token', 'accessToken'])).trim() || TOKEN_DEFAULT;
  const source = text(configValue(cfg, ['source', 'sourceId', 'source_id'])).trim();
  sourceId = source || SOURCE_DEFAULT;
}

/* ============================ HTTP ============================ */

function buildUrl(path, params, base) {
  let url = trimBase(base || currentBase()) + (text(path).charAt(0) === '/' ? text(path) : '/' + text(path));
  const keys = Object.keys(params || {});
  for (let i = 0; i < keys.length; i++) {
    const value = params[keys[i]];
    if (value === undefined || value === null || value === '') continue;
    url = appendQuery(url, keys[i], value);
  }
  if (accessToken) url = appendQuery(url, 'at', accessToken);
  return url;
}

/** 异步 GET：App 的 req() 默认 async:false，会同步阻塞 JS 线程（界面卡住）。 */
function httpGetAsync(url, timeout, headers) {
  const ms = timeout || 10000;
  return new Promise(function (resolve) {
    let done = false;
    const finish = function (res) {
      if (done) return;
      done = true;
      resolve(res && typeof res === 'object' ? res : { code: 0, content: '' });
    };
    try {
      if (typeof _http !== 'function') {
        finish(req(url, { method: 'GET', headers: headers || { 'User-Agent': UA }, timeout: ms }));
        return;
      }
      const timer = setTimeout(function () { finish({ code: 0, content: '', error: 'timeout' }); }, ms + 1500);
      _http(url, {
        method: 'GET',
        headers: headers || { 'User-Agent': UA },
        timeout: ms,
        complete: function (res) { clearTimeout(timer); finish(res); },
      });
    } catch (e) {
      finish({ code: 0, content: '', error: String(e) });
    }
  });
}

/* ================== 代理地址择优：内网 IPv4 / 公网 IPv6 / 域名 ================== */

/** 探活一个代理地址：GET /health（该接口不需要口令）。 */
async function probeBase(base, timeout) {
  try {
    const resp = await httpGetAsync(trimBase(base) + '/health', timeout || PROBE_BASE_TIMEOUT);
    const code = Number(resp && resp.code) || 0;
    return code >= 200 && code < 500;
  } catch (e) {
    return false;
  }
}

/**
 * 探活一批候选地址。
 * App 的 req() 默认同步阻塞（Promise.all 并行不了），有 _http 时才走真并发；
 * 没有 _http 就按顺序探、命中即停（顺序已按"内网优先"排好）。
 */
async function probeBases(list) {
  const results = [];
  if (typeof _http === 'function') {
    const jobs = [];
    for (let i = 0; i < list.length; i++) jobs.push(probeBase(list[i], PROBE_BASE_TIMEOUT));
    const out = await Promise.all(jobs);
    for (let i = 0; i < list.length; i++) results[i] = !!(out[i]);
    return results;
  }
  for (let i = 0; i < list.length; i++) {
    results[i] = await probeBase(list[i], PROBE_BASE_TIMEOUT);
    if (results[i]) break;
  }
  return results;
}

/** 问一个地址的 /api/discover：服务端按来源 IP 判断内外网并给推荐地址。 */
function discoverOne(base) {
  return new Promise(function (resolve) {
    let done = false;
    const finish = function (value) { if (done) return; done = true; resolve(value); };
    const url = trimBase(base) + '/api/discover?at=' + encodeValue(accessToken);
    const timer = setTimeout(function () { finish(null); }, DISCOVER_TIMEOUT);
    try {
      if (typeof _http !== 'function') {
        const resp = req(url, { method: 'GET', headers: { 'User-Agent': UA, Accept: 'application/json' }, timeout: DISCOVER_TIMEOUT });
        clearTimeout(timer);
        const code = Number(resp && resp.code) || 0;
        finish(code >= 200 && code < 300 ? safeJson(resp && resp.content, {}) : null);
        return;
      }
      _http(url, {
        method: 'GET',
        headers: { 'User-Agent': UA, Accept: 'application/json' },
        timeout: DISCOVER_TIMEOUT,
        complete: function (resp) {
          clearTimeout(timer);
          const code = Number(resp && resp.code) || 0;
          finish(code >= 200 && code < 300 ? safeJson(resp && resp.content, {}) : null);
        },
      });
    } catch (e) {
      clearTimeout(timer);
      finish(null);
    }
  });
}

/** 并行问多个地址，取第一个应答的（谁快用谁，不等那些超时的）。 */
async function discoverAny(bases) {
  if (!bases.length) return null;
  let pending = bases.length;
  let hit = null;
  return new Promise(function (resolve) {
    for (let i = 0; i < bases.length; i++) {
      discoverOne(bases[i]).then(function (data) {
        if (data && !hit) { hit = data; resolve(data); }
        pending -= 1;
        if (!hit && pending <= 0) resolve(null);
      });
    }
  });
}

/** 并行探活，取第一个通的（不等其它超时的）。 */
async function probeAny(list, timeout) {
  if (!list.length) return '';
  const ms = timeout || PROBE_BASE_TIMEOUT;
  let pending = list.length;
  let hit = '';
  return new Promise(function (resolve) {
    for (let i = 0; i < list.length; i++) {
      probeBase(list[i], ms).then(function (ok) {
        if (ok && !hit) { hit = list[i]; resolve(hit); }
        pending -= 1;
        if (!hit && pending <= 0) resolve('');
      });
    }
  });
}

/** 给 Promise 加超时上限：超时先返回 null，底层任务继续跑。 */
function withTimeout(promise, ms) {
  return new Promise(function (resolve) {
    let done = false;
    const timer = setTimeout(function () { if (!done) { done = true; resolve(null); } }, ms);
    Promise.resolve(promise).then(function (v) {
      if (done) return;
      done = true; clearTimeout(timer); resolve(v);
    }, function () {
      if (done) return;
      done = true; clearTimeout(timer); resolve(null);
    });
  });
}

/**
 * 挑一条最合适的代理地址：
 *   1) 内网 IPv4 能连通 -> 用内网地址（设备就在局域网，走内网更快更稳）
 *   2) 否则用公网 IPv6（dynv6 主机名）
 *   3) IPv6 不通 -> 用域名（HTTPS 反代）
 * 判定靠服务端 /api/discover：它看得到本机的来源 IP，直接判断在不在局域网；
 * 老服务端没这接口时退回本地探测（内网 IPv4 优先，其余按配置顺序）。
 * 结果会记住；后续请求若整体网络不通，会重新择优一次。
 */
async function resolveBase(force) {
  if (baseChoice.resolved && !force) return currentBase();
  if (baseChoice.pending) return baseChoice.pending;
  const task = (async function () {
    const localBases = [];
    for (let i = 0; i < proxyBases.length; i++) {
      const b = trimBase(proxyBases[i]);
      if (b && localBases.indexOf(b) < 0) localBases.push(b);
    }
    const order = [];
    const push = function (value) {
      const b = trimBase(value);
      if (b && order.indexOf(b) < 0) order.push(b);
    };
    let recommended = '';
    // 1) 问服务端（并行竞速，谁先答应用谁）。服务端的答案只用来"补充"地址
    //    （例如它知道自己的内网 IPv4、域名），最终顺序以用户配置的优先级为准。
    const info = await discoverAny(localBases);
    if (info) recommended = trimBase(text(info.recommended || ''));
    // 内网候选排最前：ext 里写的那台优先（用户在局域网里的设备），服务端报告的补后面
    for (let i = 0; i < lanBases.length; i++) push(lanBases[i]);
    if (info && Array.isArray(info.lan)) for (const b of info.lan) if (isLanIpv4(b)) push(b);
    for (let i = 0; i < localBases.length; i++) if (isLanIpv4(localBases[i])) push(localBases[i]);
    // 其余按用户配置顺序（多台后端互为备份，顺序 = 用户给的优先级）
    for (let i = 0; i < localBases.length; i++) if (!isLanIpv4(localBases[i])) push(localBases[i]);
    // 用户没配过、但服务端知道的地址，补到最后（多一条路）
    if (info) {
      const extra = Array.isArray(info.candidates) ? info.candidates : [];
      for (let i = 0; i < extra.length; i++) push(text(extra[i]));
    }
    if (!order.length && recommended) push(recommended);
    if (!order.length) return currentBase();
    // 2) 探活判定：
    //    内网地址通不通，只有客户端自己知道（服务端看到的来源 IP 可能被
    //    Docker/NAT 改写成网关地址）。所以内网能不能连上由本机探活说了算：
    //      内网通   -> 当前就在局域网，用内网 IPv4（更快更稳）
    //      内网不通 -> 在外网，用公网 IPv6（dynv6 主机名）；不通再退域名
    //    两组并行探，互不等待。
    const lanList = [];
    const pubList = [];
    for (let i = 0; i < order.length; i++) {
      if (isLanIpv4(order[i])) lanList.push(order[i]);
      else pubList.push(order[i]);
    }
    const lanTask = lanList.length ? probeAny(lanList, LAN_PROBE_TIMEOUT) : Promise.resolve('');
    const pubTask = (async function () {
      // pubList 的顺序就是优先级（内网 <-> 公网 <-> 域名），取第一个探通的。
      const first = await probeAny(pubList, WAN_PROBE_TIMEOUT);
      if (first) return first;
      return await probeAny(pubList, WAN_PROBE_TIMEOUT_LONG);   // 第二轮：给慢的域名更多时间
    })();
    const probed = await Promise.all([lanTask, pubTask]);
    const best = probed[0] || probed[1] || '';
    if (best) {
      const others = [];
      for (let i = 0; i < proxyBases.length; i++) {
        const b = trimBase(proxyBases[i]);
        if (b && b !== best && others.indexOf(b) < 0) others.push(b);
      }
      proxyBases = [best].concat(others);
      console.log('[红果短剧] 代理地址择优 -> ' + best + (info ? '（服务端判定：' + (info.isLan ? '局域网' : '外网') + '，来源 ' + text(info.clientIp || '') + '）' : '（本地探测）'));
    } else {
      console.log('[红果短剧] 候选地址都探不通，保持 ' + currentBase());
    }
    baseChoice.resolved = true;
    baseChoice.pending = null;
    return currentBase();
  })();
  baseChoice.pending = task;
  try {
    return await task;
  } catch (e) {
    baseChoice.pending = null;
    return currentBase();
  }
}

/** GET JSON。失败时返回 {ok:false,error}，绝不抛异常。 */
async function apiGet(path, params, timeout) {
  await withTimeout(resolveBase(false), BASE_RESOLVE_WAIT);
  let lastError = '';
  let lastStatus = 0;
  let networkDown = true;
  for (let round = 0; round < 2; round++) {
    for (let i = 0; i < proxyBases.length; i++) {
      const url = buildUrl(path, params, proxyBases[i]);
      try {
        const resp = await req(url, {
          method: 'GET',
          headers: { 'User-Agent': UA, Accept: 'application/json' },
          timeout: timeout || TIMEOUT_API,
        });
        const code = Number(resp && resp.code) || 0;
        const body = resp && typeof resp.content === 'string' ? resp.content : '';
        if (!code) {
          lastError = '代理无响应';
          continue;
        }
        networkDown = false;
        if (code < 200 || code >= 300) {
          lastStatus = code;
          lastError = 'HTTP ' + code + (body ? '：' + body.slice(0, 160) : '');
          if (code !== 429 && code < 500) break;
          continue;
        }
        return { ok: true, data: safeJson(body, {}), status: code, error: '' };
      } catch (e) {
        lastError = text(e && e.message ? e.message : e);
      }
    }
    // 所有地址都在网络层失败（连接不通/超时）：重新择优一次再试。
    if (!networkDown || round > 0) break;
    baseChoice.resolved = false;
    await withTimeout(resolveBase(true), BASE_RESOLVE_WAIT);
  }
  return { ok: false, data: {}, status: lastStatus, error: lastError || '请求失败' };
}

/** 后台异步 POST：预热用，不阻塞 App 界面（complete 必须给，否则宿主会退回同步 req）。 */
function apiPostAsync(path, body) {
  try {
    const url = buildUrl(path, {});
    const headers = { 'User-Agent': UA, Accept: 'application/json', 'Content-Type': 'application/json' };
    const payload = JSON.stringify(body || {});
    if (typeof _http !== 'function') {
      void req(url, { method: 'POST', headers: headers, body: payload, timeout: 15000 });
      return;
    }
    _http(url, { method: 'POST', headers: headers, body: payload, timeout: 15000, complete: function () {} });
  } catch (e) {
    /* 后台预热失败无所谓 */
  }
}

/** POST JSON（服务端 /api/prewarm 等写接口）。 */
async function apiPost(path, body, timeout) {
  await withTimeout(resolveBase(false), BASE_RESOLVE_WAIT);
  let lastError = '';
  let lastStatus = 0;
  let networkDown = true;
  for (let round = 0; round < 2; round++) {
    for (let i = 0; i < proxyBases.length; i++) {
      const url = buildUrl(path, {}, proxyBases[i]);
      try {
        const resp = await req(url, {
          method: 'POST',
          headers: { 'User-Agent': UA, Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify(body || {}),
          timeout: timeout || TIMEOUT_API,
        });
        const code = Number(resp && resp.code) || 0;
        const raw = resp && typeof resp.content === 'string' ? resp.content : '';
        if (code >= 200 && code < 300) return { ok: true, data: safeJson(raw, {}), status: code, error: '' };
        if (code) networkDown = false;
        lastStatus = code;
        lastError = 'HTTP ' + code + (raw ? '：' + raw.slice(0, 160) : '');
        if (code && code < 500 && code !== 429) break;
      } catch (e) {
        lastError = text(e && e.message ? e.message : e);
      }
    }
    if (!networkDown || round > 0) break;
    baseChoice.resolved = false;
    await withTimeout(resolveBase(true), BASE_RESOLVE_WAIT);
  }
  return { ok: false, data: {}, status: lastStatus, error: lastError || '请求失败' };
}

/* ============================ 数据映射 ============================ */

function mapItem(item) {
  const src = item || {};
  const tags = Array.isArray(src.tags) ? src.tags.join(',') : text(src.tags);
  return {
    vod_id: text(src.id),
    vod_name: text(src.title || src.name),
    vod_pic: text(src.cover || src.pic),
    vod_remarks: text(src.remarks),
    vod_year: text(src.year),
    vod_area: text(src.area),
    vod_actor: '',
    vod_content: text(src.desc),
    vod_tag: tags,
  };
}

function mapItems(items) {
  const list = [];
  const source = Array.isArray(items) ? items : [];
  for (let i = 0; i < source.length; i++) {
    const mapped = mapItem(source[i]);
    if (!mapped.vod_id) continue;
    list.push(mapped);
  }
  return list;
}

/** 失败时给一条能看懂原因的诊断卡，避免用户以为源坏了。 */
function diagnostic(title, message) {
  return {
    vod_id: 'diagnostic:' + title,
    vod_name: title,
    vod_pic: '',
    vod_remarks: VERSION,
    vod_year: '',
    vod_area: '',
    vod_actor: '',
    vod_content: text(message),
    vod_tag: '诊断',
  };
}

/* ============================ 清晰度线路 ============================ */

/**
 * 线路名 -> { tier, mode }。
 *   tier = 清晰度档位（auto/1080p/.../compat/original）
 *   mode = 'direct' 直连（服务端解密后渐进吐字节，首字节 0.3~2.5 秒）
 *          'hls'    服务端转码 H.264（任何设备都能播，VVC 档冷启动要 20~30 秒）
 * 切线路时以线路名为准，剧集 id 里的标记只作兜底。
 */
function parseLine(flag) {
  const value = text(flag).trim();
  if (!value) return { tier: '', mode: '' };
  let tier = '';
  if (value.indexOf('原画') >= 0) tier = 'original';
  else if (value.indexOf('兼容') >= 0) tier = 'compat';
  else if (value.indexOf('自动') >= 0) tier = 'auto';
  else {
    const matched = value.match(/(\d{3,4})\s*[pP]/);
    if (matched) {
      const key = matched[1].toLowerCase() + 'p';
      if (HLS_TIERS.indexOf(key) >= 0) tier = key;
    }
  }
  if (!tier) return { tier: '', mode: '' };
  const direct = value.indexOf('直连') >= 0 || tier === 'original' || tier === 'compat';
  return { tier: tier, mode: direct ? 'direct' : 'hls' };
}

/** 兼容旧调用：只要清晰度档位。 */
function qualityFromFlag(flag) {
  return parseLine(flag).tier;
}

/** 剧集 id -> { episodeId, tier, mode }。 */
function parseEpisodeId(raw) {
  const value = text(raw).trim();
  const parts = value.split(QUALITY_SEP);
  if (parts.length < 2) return { episodeId: value, tier: '', mode: '' };
  return {
    episodeId: parts[0],
    tier: text(parts[1]).trim().toLowerCase(),
    mode: text(parts[2] || '').trim().toLowerCase(),
  };
}

function buildEpisodeId(episodeId, tier, mode) {
  return text(episodeId) + QUALITY_SEP + text(tier) + QUALITY_SEP + text(mode || 'hls');
}

/**
 * 线路顺序按实测稳定性排：
 *   1) 原画直链（服务端解密后渐进吐字节，HEVC，电视硬解即可，最流畅）
 *   2) 360P 兼容（H.264 直链，任何设备都能播）
 *   3) 自动（最高·转码）
 *   4) 各档位：HEVC/H.264 给直连（秒开）；VVC 只给转码线
 *      （很多电视没有 H.266 解码器，VVC 直连会播放失败并触发 App 自动换源）
 */
function fallbackLines() {
  const lines = [
    { name: '原画（直连·最稳）', tier: 'original', mode: 'direct' },
    { name: '360P兼容（直连·H.264）', tier: 'compat', mode: 'direct' },
    { name: '自动（最高·转码）', tier: 'auto', mode: 'hls' },
  ];
  for (let i = 0; i < HLS_TIERS.length; i++) {
    lines.push({ name: HLS_TIERS[i].toUpperCase() + '转码（通用）', tier: HLS_TIERS[i], mode: 'hls' });
  }
  return lines;
}

/**
 * 按服务端给出的真实档位与编码生成线路：
 *   HEVC / H.264 → 只给「直连」线（秒开，绝大多数电视/手机能硬解）
 *   VVC          → 「转码（通用）」+「直连（秒开，需设备支持 VVC）」两条
 * 服务端实测：直连首字节 0.3~2.5 秒，VVC 转码要 20~30 秒。
 */
function buildLines(options) {
  const lines = [
    { name: '原画（直连·最稳）', tier: 'original', mode: 'direct' },
    { name: '360P兼容（直连·H.264）', tier: 'compat', mode: 'direct' },
    { name: '自动（最高·转码）', tier: 'auto', mode: 'hls' },
  ];
  const byKey = {};
  for (let i = 0; i < options.length; i++) {
    const option = options[i] || {};
    byKey[text(option.key).trim().toLowerCase()] = option;
  }
  for (let i = 0; i < HLS_TIERS.length; i++) {
    const tier = HLS_TIERS[i];
    const option = byKey[tier];
    if (!option) continue;
    const codec = text(option.codec).trim().toLowerCase();
    const height = Number(option.height) || 0;
    const label = height ? height + 'P' : tier.toUpperCase();
    if (codec === 'vvc') {
      // VVC 不给直连：设备多半解不了 H.266，直连播放失败会让 App 自动换源，
      // 用户看到的现象就是"所有线路都变成最高画质"。转码慢一点，但画质是对的。
      lines.push({ name: label + '转码（冷启稍慢）', tier: tier, mode: 'hls' });
    } else if (codec === 'hevc') {
      lines.push({ name: label + '直连（HEVC·秒开）', tier: tier, mode: 'direct' });
    } else if (codec === 'h264') {
      lines.push({ name: label + '直连（H.264·秒开）', tier: tier, mode: 'direct' });
    } else {
      lines.push({ name: label + '转码（通用）', tier: tier, mode: 'hls' });
    }
  }
  return lines;
}

/** 记下一部剧的真实档位与编码（来自 /api/play）。 */
function rememberQuality(seriesKey, options) {
  const key = text(seriesKey).trim();
  const list = Array.isArray(options) ? options : [];
  if (!key || !list.length) return;
  const meta = {};
  for (let i = 0; i < list.length; i++) {
    const option = list[i] || {};
    const tier = text(option.key).trim().toLowerCase();
    if (!tier) continue;
    meta[tier] = {
      codec: text(option.codec).trim().toLowerCase(),
      height: Number(option.height) || 0,
      transcode: !!option.transcode,
    };
  }
  qualityMeta[key] = meta;
}

/** 补记单个档位的编码（探活时从响应头学到的）。 */
function rememberTierCodec(seriesKey, tier, codec, height) {
  const key = text(seriesKey).trim();
  const t = text(tier).trim().toLowerCase();
  if (!key || !t || !codec) return;
  if (!qualityMeta[key]) qualityMeta[key] = {};
  const prev = qualityMeta[key][t] || {};
  qualityMeta[key][t] = { codec: codec, height: height || prev.height || 0, transcode: codec === 'vvc' };
}

/** 取某剧某档的编码元数据。 */
function tierMetaOf(seriesKey, tier) {
  const meta = qualityMeta[text(seriesKey).trim()];
  if (!meta) return null;
  return meta[text(tier).trim().toLowerCase()] || null;
}

/** 低一档的清晰度。 */
function lowerTier(tier) {
  const idx = HLS_TIERS.indexOf(text(tier).trim().toLowerCase());
  if (idx <= 0) return '';
  return HLS_TIERS[idx - 1];
}

/**
 * 决定某档用「直连」还是「转码」。
 *   VVC(H.266)  -> 一律转码：绝大多数电视/手机没有 H.266 解码器，直连会播放失败并触发
 *                  App 自动换源，用户看到的现象就是"所有线路都是最高画质"。
 *   HEVC/H.264  -> 直连（服务端解密后渐进吐字节，秒开、转场最稳）。
 *   没有元数据     -> 探一次直连地址，按服务端回的 x-stream-codec / x-stream-quality 判定：
 *                  VVC、或档位被顶上（请求 720p 却回 1080p）都改走转码。
 * 结果按「集+档」缓存，同一集同一档只探一次。
 */
const routeModeCache = {};
async function routeMode(episodeId, seriesKey, tier) {
  if (tier === 'original' || tier === 'compat') return 'direct';
  const cacheKey = text(episodeId).trim() + '|' + tier;
  if (routeModeCache[cacheKey]) return routeModeCache[cacheKey];
  let mode = 'hls';
  const probe = await probeMp4(playAddress(episodeId, tier, 'direct'), PROBE_FALLBACK);
  const info = streamMetaOf(probe);
  if (probe.ok && (info.codec === 'hevc' || info.codec === 'h264')) {
    const wrongTier = info.quality && info.quality !== tier && info.quality !== 'auto';
    mode = wrongTier ? 'hls' : 'direct';
    rememberTierCodec(seriesKey, tier, info.codec);
  } else if (info.codec === 'vvc') {
    rememberTierCodec(seriesKey, tier, info.codec);
    mode = 'hls';
  } else {
    mode = 'hls';
  }
  routeModeCache[cacheKey] = mode;
  return mode;
}

/** 取某集真实存在的清晰度档位与编码（异步，不阻塞界面）。 */
async function fetchQualityOptions(episodeId, timeout) {
  try {
    const url = buildUrl('/api/play', { source: sourceId, id: episodeId });
    const resp = await httpGetAsync(url, timeout || 5000, { 'User-Agent': UA, Accept: 'application/json' });
    const code = Number(resp && resp.code) || 0;
    if (code < 200 || code >= 300) return [];
    const data = safeJson(resp && resp.content ? resp.content : '', {});
    const options = data && data.quality && Array.isArray(data.quality.options) ? data.quality.options : [];
    return options;
  } catch (e) {
    return [];
  }
}

/** 把代理返回的相对地址补成绝对地址（可指定后端，跨后端 failover 用）。 */
function absoluteFor(path, base) {
  const raw = text(path).trim();
  if (!raw) return '';
  if (raw.indexOf('http://') === 0 || raw.indexOf('https://') === 0) return raw;
  const b = trimBase(base || currentBase());
  return raw.charAt(0) === '/' ? b + raw : b + '/' + raw;
}

/** 当前可用的后端列表（按优先级去重，跨后端 failover 用）。 */
function backendList() {
  const list = [];
  for (let i = 0; i < proxyBases.length; i++) {
    const b = trimBase(proxyBases[i]);
    if (b && list.indexOf(b) < 0) list.push(b);
  }
  return list;
}

/** 某清晰度对应的播放地址（带访问口令），可指定后端。 */
function playAddress(episodeId, tier, mode, base) {
  const id = encodeValue(episodeId);
  const direct = mode === 'direct';
  const build = function (path) { return withToken(absoluteFor(path, base)); };
  if (direct) {
    const q = tier === 'original' ? 'auto' : (tier === 'compat' ? 'compat' : tier);
    // vvc=1：允许直出 VVC 档位（设备解不了时走转码线路）
    return build('/api/stream/' + id + '?q=' + encodeValue(q) + '&vvc=1');
  }
  const t = tier === 'original' ? 'auto' : (tier === 'compat' ? 'compat' : tier);
  return build('/api/tc/' + id + '/' + encodeValue(t) + '/index.m3u8');
}

/**
 * 探活结果能不能真的交给播放器：
 *   直连线：必须通 + 编码不是 VVC + 档位没被顶上（请求 720p 却回 1080p 就说明被顶上）
 *   转码线：通即可；超时(code=0)也算可用——VVC 转码冷启动本来就要几十秒，
 *           交给播放器等，比换错线强。
 */
function acceptableProbe(probe, tier, mode) {
  if (mode !== 'direct') return probe.ok || !probe.code;
  if (!probe.ok) return false;
  const info = streamMetaOf(probe);
  if (info.codec === 'vvc') return false;
  if (tier !== 'original' && info.quality && info.quality !== tier && info.quality !== 'auto') return false;
  return true;
}

function mediaFormat(mode) {
  return mode === 'direct' ? MIME_MP4 : MIME_HLS;
}

/**
 * 换线顺序（上游限流/硬错误时用，优先保持同一分辨率）：
 *   360P 兼容直连 → 360P 转码（同为 360P H.264，但走 official 通道；
 *                   compat 通道被限流拉闸时实测 compat 直连 503、360P 转码 200）
 *   其它档位直连 → 同档转码 → 360P 兼容 → 原画直连 → 自动转码
 */
function fallbackChain(tier, mode, seriesKey) {
  const chain = [];
  const key = text(tier).trim().toLowerCase();
  const meta = tierMetaOf(seriesKey, tier);
  const vvc = meta ? meta.codec === 'vvc' : (key === '720p' || key === '540p' || key === '480p' || key === '360p');
  if (tier === 'compat') {
    // 用户选「360P兼容」就是图 H.264 通用；compat 通道被限流时：
    // 1) 首选「原画直连」：HEVC，实测设备能硬解，直连 MP4 起播瞬间、无 HLS 缓冲阈值；
    // 2) 其次「360P 转码」：H.264 通用，但走 HLS 有起播缓冲阈值。
    chain.push({ tier: 'original', mode: 'direct' });
    chain.push({ tier: '360p', mode: 'hls' });
  } else if (tier === 'original' || tier === 'auto') {
    chain.push({ tier: 'compat', mode: 'direct' });
    if (tier !== 'auto') chain.push({ tier: 'auto', mode: 'hls' });
  } else if (mode === 'direct') {
    // 直连失败：换成同档转码（换个通道，仍是这个分辨率）。
    chain.push({ tier: tier, mode: 'hls' });
    const lower = lowerTier(tier);
    if (vvc && lower) chain.push({ tier: lower, mode: 'hls' });
    chain.push({ tier: 'compat', mode: 'direct' });
  } else {
    // 转码失败（槽位满 / 冷启动被超时）：先试低一档转码，再退通用直连线。
    const lower = lowerTier(tier);
    if (lower) chain.push({ tier: lower, mode: 'hls' });
    // VVC 档不给同档直连：那是裸 H.266，设备解不了（曾经的表现就是"全变最高画质"）。
    if (!vvc) chain.push({ tier: tier, mode: 'direct' });
    chain.push({ tier: 'compat', mode: 'direct' });
  }
  if (tier !== 'compat' && tier !== 'original') chain.push({ tier: 'original', mode: 'direct' });
  chain.push({ tier: 'auto', mode: 'hls' });
  return chain;
}


/* ============================ 剧集顺序（下一集预加载用） ============================ */

function rememberEpisodeOrder(seriesId, episodes) {
  const key = text(seriesId).trim();
  const list = Array.isArray(episodes) ? episodes : [];
  if (!key || !list.length) return;
  for (let i = 0; i < list.length; i++) {
    const episodeId = text(list[i] && list[i].id).trim();
    if (episodeId) episodeSeries[episodeId] = key;
  }
  if (list.length < 2) return;
  const next = {};
  for (let i = 0; i < list.length - 1; i++) {
    const current = text(list[i] && list[i].id).trim();
    const following = text(list[i + 1] && list[i + 1].id).trim();
    if (current && following) next[current] = following;
  }
  if (!Object.keys(next).length) return;
  for (let i = 0; i < episodeOrders.length; i++) {
    if (episodeOrders[i].seriesId === key) {
      episodeOrders[i].next = next;
      return;
    }
  }
  episodeOrders.unshift({ seriesId: key, next: next });
  if (episodeOrders.length > 8) episodeOrders.length = 8;
}

function nextEpisodeId(episodeId) {
  const key = text(episodeId).trim();
  if (!key) return '';
  for (let i = 0; i < episodeOrders.length; i++) {
    const next = episodeOrders[i].next || {};
    if (Object.prototype.hasOwnProperty.call(next, key)) return text(next[key]).trim();
  }
  return '';
}

/* ============================ 播放探活 ============================ */

/** HLS 探活：清单必须以 #EXTM3U 开头。 */
/** 大小写不敏感地取响应头（App 的 req/_http 头大小写不固定）。 */
function headerValue(headers, name) {
  if (!headers || typeof headers !== 'object') return '';
  const lower = String(name).toLowerCase();
  const keys = Object.keys(headers);
  for (let i = 0; i < keys.length; i++) {
    if (keys[i].toLowerCase() === lower) return text(headers[keys[i]]);
  }
  return '';
}

/**
 * 从直连探活结果里读服务端报告的真实编码与档位。
 * 上游 /api/stream 响应头带 x-stream-codec(vvc/hevc/h264) 与 x-stream-quality(实际档位)，
 * 这是判断「该档能不能直连播放」的唯一可靠依据，且不依赖服务端版本。
 */
function streamMetaOf(probe) {
  return {
    codec: headerValue(probe && probe.headers, 'x-stream-codec').toLowerCase(),
    quality: headerValue(probe && probe.headers, 'x-stream-quality').toLowerCase(),
  };
}

async function probeHls(url, timeout, attempts) {
  let lastError = '';
  let lastCode = 0;
  const total = Math.max(1, Number(attempts) || 2);
  for (let attempt = 0; attempt < total; attempt++) {
    try {
      const resp = await httpGetAsync(url, timeout || TIMEOUT_MEDIA, { 'User-Agent': UA, Accept: MIME_HLS });
      lastCode = Number(resp && resp.code) || 0;
      const headers = (resp && resp.headers) || {};
      const body = resp && typeof resp.content === 'string' ? resp.content : '';
      if (lastCode >= 200 && lastCode < 300 && body.replace(/^\s+/, '').indexOf('#EXTM3U') === 0) {
        return { ok: true, code: lastCode, error: '', headers: headers };
      }
      lastError = 'HTTP ' + lastCode + (body ? '：' + body.slice(0, 120) : '：空响应');
      // 503/429 = 服务端转码槽位已满或上游限流：再重试只会让用户多等，直接放弃。
      if (lastCode === 503 || lastCode === 429) break;
      if (lastCode && lastCode < 500) break;
    } catch (e) {
      lastError = text(e && e.message ? e.message : e);
    }
    if (attempt < total - 1) await sleep(1200);
  }
  return { ok: false, code: lastCode, error: lastError || 'HLS 清单不可用', headers: {} };
}

/** MP4 探活：只取 1KB，避免把整集拉进猫源内存。 */
async function probeMp4(url, timeout) {
  try {
    const resp = await httpGetAsync(url, timeout || TIMEOUT_MEDIA, { 'User-Agent': UA, Accept: '*/*', Range: 'bytes=0-1023' });
    const code = Number(resp && resp.code) || 0;
    const headers = (resp && resp.headers) || {};
    if (code >= 200 && code < 300) return { ok: true, code: code, error: '', headers: headers };
    const body = resp && typeof resp.content === 'string' ? resp.content : '';
    return { ok: false, code: code, error: 'HTTP ' + code + (body ? '：' + body.slice(0, 120) : ''), headers: headers };
  } catch (e) {
    return { ok: false, code: 0, error: text(e && e.message ? e.message : e), headers: {} };
  }
}

async function probeMedia(url, mode, timeout) {
  // 最多等 PROBE_TIMEOUT：服务端冷转码可能要几十秒，不能把 App 的 JS 线程卡住。
  const cap = timeout || PROBE_TIMEOUT;
  const result = mediaFormat(mode) === MIME_HLS
    ? await probeHls(url, cap, 1)
    : await probeMp4(url, cap);
  // hard = 确定性错误（401/404 等）：必须换线；503/429/超时属于软失败，继续沿用所选地址。
  result.hard = !!result.code && result.code >= 400 && result.code < 500 && result.code !== 429;
  return result;
}

/* ============================ 下一集预加载 ============================ */

/**
 * 让服务端把下一集提前备好：
 *   - 直链线（360P 兼容 / 原画）：调用 /api/prewarm，把整集解密成 MP4 落盘；
 *     切集时 /api/stream 直接命中缓存（x-episode-cache: hit），几毫秒起播。
 *   - HLS 线：带 role=preload 请求下一集清单，服务端提前起转码并保留 5 分钟。
 * 预热必须全局单飞：服务端转码槽位有限，并发预热会挤爆队列。
 */
function preloadNextEpisode(episodeId, tier, mode) {
  const current = text(episodeId).trim();
  const next = nextEpisodeId(current);
  if (!next) return;
  // 同一集只预热一次：服务端只有 2 个转码槽位，若每换一个清晰度就再建一个
  // “下一集预热”任务，槽位会被预热任务占满，当前集切档要排队 30 秒。
  const wanted = tier === 'original' ? 'auto' : tier;
  // 同时预热 auto 档：档位预热若失败（上游限流 / 该档取不到），服务端 open() 会回退到
  // 同一集的 auto 缓存（v2.2.2 已放开 wanted=auto 的回退校验），点档位直连也能命中缓存，
  // 不会掉到「边播边从上游拉 -> 上游一断播放器崩 -> App 换源」。
  const autoFallbackKey = next + '|auto-fallback';
  if (wanted !== 'auto' && !Object.prototype.hasOwnProperty.call(preloadSeen, autoFallbackKey)) {
    preloadSeen[autoFallbackKey] = 1;
    apiPostAsync('/api/prewarm', { source: sourceId, id: next, quality: 'auto' });
  }
  const seenKey = next + '|' + wanted;
  if (Object.prototype.hasOwnProperty.call(preloadSeen, seenKey)) return;
  if (preloadBusy) {
    // 已有预热在跑：只保留最新一条待办，且同一集不重复排。
    if (!preloadPending || preloadPending.episodeId !== current) preloadPending = { episodeId: current, tier: tier, mode: mode };
    return;
  }
  preloadBusy = true;
  void (async function () {
    try {
      const url = playAddress(next, tier, mode);
      // 一律让服务端把下一集该档位解密进本地缓存：
      //   直链线（360P 兼容 / 原画）：切集直接命中缓存，几毫秒起播；
      //   HLS 线：转码读本地文件，VVC 档不必再等整集下载（冷启播 20~30 秒的根因）。
      // 不再额外起 role=preload 转码任务：那会占住服务端仅有的 2 个转码槽位 5 分钟，
      // 导致用户切清晰度时当前集要排队。
      const warm = await apiPost('/api/prewarm', { source: sourceId, id: next, quality: wanted }, 15000);
      console.log('[红果短剧] 下一集解密缓存预热 episode=' + next + ' quality=' + wanted + ' -> ' + (warm.ok ? '已接受' : '失败 ' + warm.error));
      if (warm.ok && mode === 'direct') await probeMp4(url);
      preloadSeen[seenKey] = wanted;
      const seenKeys = Object.keys(preloadSeen);
      if (seenKeys.length > 40) {
        for (let i = 0; i < seenKeys.length - 40; i++) delete preloadSeen[seenKeys[i]];
      }
    } catch (e) {
      console.log('[红果短剧] 下一集预热失败：' + text(e && e.message ? e.message : e));
    } finally {
      preloadBusy = false;
      const pending = preloadPending;
      preloadPending = null;
      if (pending) preloadNextEpisode(pending.episodeId, pending.tier, pending.mode);
    }
  })();
}

/* ============================ 路由 ============================ */

function init(context) {
  try {
    let ext = context;
    if (context && typeof context === 'object') {
      if (context.ext !== undefined && context.ext !== null) ext = context.ext;
      else if (context.extend !== undefined && context.extend !== null) ext = context.extend;
    }
    applyConfig(ext);
    baseChoice.resolved = false;
    baseChoice.pending = null;
    console.log('[红果短剧] ' + VERSION + ' init proxy=' + proxyBases[0] + ' token=' + (accessToken ? 'yes' : 'no'));
    // 后台并行探活择优（局域网走内网 IPv4，外网走 IPv6/域名），不阻塞界面。
    void resolveBase(false);
  } catch (e) {
    proxyBases = defaultBases();
    accessToken = '';
    sourceId = SOURCE_DEFAULT;
    console.log('[红果短剧] ' + VERSION + ' init 使用默认代理');
  }
  return true;
}

async function home(filter) {
  const result = await apiGet('/api/home', { source: sourceId }, TIMEOUT_API);
  if (!result.ok) {
    return JSON.stringify({ class: [], filters: {}, list: [diagnostic('红果首页加载失败', result.error)] });
  }
  const data = result.data || {};
  const classes = [];
  const rawClasses = Array.isArray(data.classes) ? data.classes : [];
  for (let i = 0; i < rawClasses.length; i++) {
    const item = rawClasses[i] || {};
    const id = text(item.id || item.type_id).trim();
    const name = text(item.name || item.type_name).trim();
    if (!id || !name) continue;
    classes.push({ type_id: id, type_name: name });
  }
  if (!classes.length) classes.push({ type_id: 'short', type_name: '短剧' });
  return JSON.stringify({ class: classes, filters: {} });
}

async function homeVod() {
  // 推荐页：服务端有四个榜单按真实评分合并的推荐池（/api/recommend），直接取用。
  const result = await apiGet('/api/recommend', { page: 1 }, TIMEOUT_API);
  let list = [];
  if (result.ok && result.data) {
    const items = Array.isArray(result.data.items) ? result.data.items : (Array.isArray(result.data.list) ? result.data.list : []);
    list = mapItems(items);
  }
  if (!list.length) {
    list.push(diagnostic('红果推荐加载失败', result.ok ? '推荐池暂时为空，稍后再试。' : result.error));
  }
  for (let i = 0; i < list.length; i++) {
    if (!list[i].vod_remarks) list[i].vod_remarks = VERSION;
  }
  return JSON.stringify({
    page: 1,
    pagecount: 1,
    limit: list.length,
    total: list.length,
    list: list,
  });
}

async function category(tid, pg, filter, extend) {
  const page = pageNumber(pg);
  const typeId = text(tid).trim() || 'short';
  const result = await apiGet('/api/category', { source: sourceId, tid: typeId, page: page }, TIMEOUT_API);
  if (!result.ok) {
    return JSON.stringify({ page: page, pagecount: page, limit: 0, total: 0, list: [diagnostic('红果分类加载失败', result.error)] });
  }
  const data = result.data || {};
  const list = mapItems(data.items);
  if (!list.length) list.push(diagnostic('红果分类为空', '第 ' + page + ' 页没有数据，换个分类或稍后再试。'));
  const hasMore = data.hasMore === true;
  return JSON.stringify({
    page: page,
    pagecount: hasMore ? page + 1 : page,
    limit: list.length,
    total: list.length,
    list: list,
  });
}

async function detail(id) {
  const vodId = text(id).trim();
  if (!vodId) return JSON.stringify({ list: [diagnostic('红果详情参数错误', '缺少影片 id。')] });
  const result = await apiGet('/api/detail', { source: sourceId, id: vodId }, TIMEOUT_API);
  if (!result.ok) {
    return JSON.stringify({ list: [diagnostic('红果详情加载失败', result.error)] });
  }
  const data = result.data || {};
  const episodes = Array.isArray(data.episodes) ? data.episodes : [];
  if (!episodes.length) {
    return JSON.stringify({ list: [diagnostic('红果详情缺少剧集', '代理没有返回可播放的剧集列表。')] });
  }
  rememberEpisodeOrder(text(data.id || vodId), episodes);
  const seriesKey = text(data.id || vodId).trim();

  // 动态线路：先问服务端要第一集的真实档位与编码（异步，不卡界面），
  // 再决定每档给「直连」（秒开）还是「转码」（任何设备可播）。
  let lines = fallbackLines();
  const firstEpisode = episodes[0] || {};
  const firstId = text(firstEpisode.id).trim();
  if (firstId) {
    const options = await fetchQualityOptions(firstId, 8000);
    if (options.length) {
      rememberQuality(seriesKey, options);
      lines = buildLines(options);
      // 把这部剧各档的真实编码也按集记一份，play() 只拿到集 id 也不怕。
      for (let e = 0; e < episodes.length; e++) {
        const eid = text(episodes[e] && episodes[e].id).trim();
        if (eid) episodeSeries[eid] = seriesKey;
      }
      console.log('[红果短剧] 动态线路 ' + lines.length + ' 条（' + seriesKey + '）：' + lines.map(function (l) { return l.name; }).join(' / '));
    }
  }
  const froms = [];
  const urls = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const chunks = [];
    for (let j = 0; j < episodes.length; j++) {
      const episode = episodes[j] || {};
      const episodeId = text(episode.id).trim();
      if (!episodeId) continue;
      const name = text(episode.name || episode.title || ('第 ' + (j + 1) + ' 集')).replace(/\$/g, '').trim();
      chunks.push((name || ('第 ' + (j + 1) + ' 集')) + '$' + buildEpisodeId(episodeId, line.tier, line.mode));
    }
    if (!chunks.length) continue;
    froms.push(line.name);
    urls.push(chunks.join('#'));
  }
  if (!froms.length) {
    return JSON.stringify({ list: [diagnostic('红果详情缺少清晰度线路', '剧集列表为空，无法生成播放线路。')] });
  }

  const tags = Array.isArray(data.tags) ? data.tags.join(',') : text(data.tags);
  const remark = text(data.remarks) || ('全' + episodes.length + '集');
  const vod = {
    vod_id: text(data.id || vodId),
    vod_name: text(data.title || '未知短剧'),
    vod_pic: absolute(data.cover),
    vod_remarks: remark + ' · ' + VERSION,
    vod_year: text(data.year),
    vod_area: text(data.area),
    vod_actor: '',
    vod_content: text(data.desc) + '\n清晰度：' + froms.join(' / '),
    vod_tag: tags,
    vod_play_from: froms.join('$$$'),
    vod_play_url: urls.join('$$$'),
  };
  return JSON.stringify({ list: [vod] });
}

/**
 * 播放。清晰度优先按线路名解析；地址由清晰度直接决定，不依赖清晰度探测。
 * 成功结果不带 msg（App 会把带 msg 的成功结果判成失败）。
 */
/** 统一构造播放结果（成功时绝不带 msg，App 才不会判定失败）。 */
function playResult(url, mode) {
  return JSON.stringify({
    parse: 0,
    url: url,
    header: { 'User-Agent': UA },
    format: mediaFormat(mode),
  });
}

async function play(flag, id) {
  const parsed = parseEpisodeId(id);
  const episodeId = parsed.episodeId;
  const lineName = text(flag);
  const line = parseLine(lineName);
  const tier = line.tier || parsed.tier || 'auto';
  const seriesKey = episodeSeries[episodeId] || episodeId;
  if (!episodeId) {
    return JSON.stringify({ parse: 0, url: '', msg: '缺少播放 ID', header: { 'User-Agent': UA } });
  }
  console.log('[红果短剧] play episode=' + episodeId + ' tier=' + tier + ' mode=' + (line.mode || parsed.mode || 'hls') + ' line=' + lineName);

  // 1) 先定通道：按这部剧该档的真实编码决定（VVC 只能转码，不能直连）。
  //    用户线路名里写的「直连」只作偏好；编码不支持时以实际能播为准。
  let mode = line.mode || parsed.mode || 'hls';
  if (tier !== 'original' && tier !== 'compat' && tier !== 'auto') {
    const meta = tierMetaOf(seriesKey, tier);
    if (meta && meta.codec) {
      mode = meta.codec === 'vvc' ? 'hls' : (line.mode === 'hls' ? 'hls' : 'direct');
    } else {
      mode = await routeMode(episodeId, seriesKey, tier);
    }
    if (mode !== (line.mode || parsed.mode || 'hls')) {
      console.log('[红果短剧] ' + tier + ' 按实际编码改用 ' + (mode === 'hls' ? '转码' : '直连') + '（' + (meta ? meta.codec : '探测') + '）');
    }
  }

  // 2) 探活：成功就直接用。
  let url = playAddress(episodeId, tier, mode);
  let probe = await probeMedia(url, mode);
  if (probe.ok) {
    // 直连线二次校验响应头：服务端可能回 VVC（设备解不了），
    // 也可能把档位顶上（请求 720p 却回 1080p/auto）——两种都必须改走转码。
    if (mode === 'direct') {
      const info = streamMetaOf(probe);
      const badCodec = info.codec === 'vvc';
      const wrongTier = info.quality && info.quality !== tier && info.quality !== 'auto' && tier !== 'original';
      if (badCodec || wrongTier) {
        console.log('[红果短剧] ' + tier + ' 直连拿到 ' + (info.codec || '?') + '/' + (info.quality || '?') + '，改走转码');
        mode = 'hls';
        url = playAddress(episodeId, tier, mode);
        probe = await probeMedia(url, mode);
      }
    }
    if (probe.ok) {
      // 转码线：后台把「当前集该档」解密落盘，服务端转码会等这份缓存，
      // 这一集再切到该档时秒开（VVC 档冷启动 20~30 秒的根因就是每次都要现下现转）。
      if (mode === 'hls' && tier !== 'auto' && tier !== 'original' && tier !== 'compat') {
        apiPostAsync('/api/prewarm', { source: sourceId, id: episodeId, quality: tier });
      }
      preloadNextEpisode(episodeId, tier, mode);
      return playResult(url, mode);
    }
  }
  console.log('[红果短剧] ' + tier + '/' + mode + ' 探活未通过（' + (probe.error || '未知') + '）');

  // 3) 换线：上游限流(503)、槽位满(503 BUSY)、硬错误(401/404) 才换。
  //    换线链已按编码过滤：VVC 档绝不退回裸 H.266 直连，只会退到转码或通用直连线。
  //    纯超时（code=0）不换：服务端只是冷启动慢/Cloudflare 转发慢，地址本身是对的，
  //    交给播放器自己等，比换错线强。
  if (probe.code !== 0) {
    const chain = fallbackChain(tier, mode, seriesKey);
    for (let i = 0; i < chain.length; i++) {
      const alt = chain[i];
      if (alt.tier === tier && alt.mode === mode) continue;
      const altUrl = playAddress(episodeId, alt.tier, alt.mode);
      const altProbe = await probeMedia(altUrl, alt.mode, PROBE_FALLBACK);
      // 转码线探活超时不算失败：它只是冷启动慢，播放器会自己等清单。
      if (altProbe.ok || (alt.mode === 'hls' && !altProbe.code)) {
        console.log('[红果短剧] 已换线 ' + tier + '/' + mode + ' -> ' + alt.tier + '/' + alt.mode);
        preloadNextEpisode(episodeId, alt.tier, alt.mode);
        return playResult(altUrl, alt.mode);
      }
    }
  }

  // 4) 跨后端 failover：同一档位/通道换一台后端再试。
  //    实测 ca（v0.15.0）扛不住 VVC 转码会 502，而 gg 能正常出片；多台后端互为备份才有意义。
  const bases = backendList();
  for (let bi = 0; bi < bases.length; bi++) {
    const backend = bases[bi];
    if (backend === currentBase()) continue;
    const altUrl = playAddress(episodeId, tier, mode, backend);
    const altProbe = await probeMedia(altUrl, mode, PROBE_FALLBACK);
    if (acceptableProbe(altProbe, tier, mode)) {
      console.log('[红果短剧] 跨后端换线 ' + tier + '/' + mode + ' -> ' + backend);
      preloadNextEpisode(episodeId, tier, mode);
      return playResult(altUrl, mode);
    }
  }

  // 5) 兜底：仍然把所选线路的真实地址交给播放器（它自带重试），绝不返回空地址。
  preloadNextEpisode(episodeId, tier, mode);
  return playResult(url, mode);
}


async function search(wd, quick, pg) {
  const page = pageNumber(pg);
  const keyword = text(wd).trim();
  if (!keyword) return JSON.stringify({ page: page, pagecount: page, limit: 0, total: 0, list: [] });
  const result = await apiGet('/api/search', { source: sourceId, q: keyword, page: page }, TIMEOUT_API);
  if (!result.ok) {
    return JSON.stringify({ page: page, pagecount: page, limit: 0, total: 0, list: [diagnostic('红果搜索失败', result.error)] });
  }
  const data = result.data || {};
  const list = mapItems(data.items);
  if (!list.length) list.push(diagnostic('红果搜索无结果', '没有匹配「' + keyword + '」的内容。'));
  const total = Number(data.total) || list.length;
  const hasMore = data.hasMore === true;
  for (let i = 0; i < list.length; i++) {
    if (!list[i].vod_remarks) list[i].vod_remarks = VERSION;
  }
  return JSON.stringify({
    page: page,
    pagecount: hasMore ? page + 1 : page,
    limit: list.length,
    total: total,
    list: list,
  });
}

/* ============================ 导出 ============================ */

export function __jsEvalReturn() {
  return { init, home, homeVod, category, detail, play, search };
}
