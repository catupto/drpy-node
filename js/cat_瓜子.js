/**
 * 猫源 · 瓜子影视（guazi API）
 * ------------------------------------------------------------------
 * 站点：https://apinew.uozvr.com（3 个实测稳定可达域名，并发竞速）
 * 全部接口为「自加密 API」：请求参数 AES-128-CBC 加密后 hex 大写放进 request_key，
 * 密钥本身用 RSA 公钥加密放进 keys，签名是 MD5；响应同样是 AES 密文(hex) + RSA 加密的 key。
 *   认证  POST /App/Authentication/Device/signUp   注册
 *         POST /App/Authentication/Device/signIn   设备号登录（固定设备已被注册，实际走这条）
 *         POST /App/Authentication/Authenticator/refresh  续期
 *   列表  POST /App/IndexList/indexList        {area,year,pageSize,sort,page,tid}
 *   详情  POST /App/IndexPlay/playInfo         {token_id,vod_id,mobile_time,token}
 *   剧集  POST /App/Resource/Vurl/show          {vurl_cloud_id,vod_d_id}
 *   搜索  POST /App/Index/findMoreVod           {keywords,order_val,page}   ← page 无效，服务端一次回全量
 *   播放  POST /App/Resource/VurlDetail/showOne {vod_d_id,vurl_id,domain_type,resolution,type}
 *
 * 加密全部走宿主原生函数：md5X / aesX / rsaX（quickjs Global.java 注册），不自带大整数实现。
 *
 * 【v2.0.0 改造说明】从「同步 req 串行 fallback」改为「_http 真并发竞速」：
 *   App 的 js/lib/http.js 把 req() 默认设成 async:false -> Global.req() 走 OkHttp
 *   **同步 execute()，阻塞 JS 线程**，所以 Promise.all + req 其实是串行，两域名竞速
 *   等于两倍等待。真并发必须自己走 _http(url, {..., complete})：
 *   Global._http() 发现 options 里有 complete 就走 requestAsync() -> OkHttp enqueue()，
 *   回调形状与 req 一致 {code,headers,content}，成功失败都回调，Promise 一定 resolve。
 *   （App 自带的 http.js 异步分支、cat_去读书/cat_斋书院 等已交付源都是这个写法。）
 *   Spider.call -> Async.run 支持路由返回 Promise（result 是 JSObject 就 then 它），
 *   所以路由可以写成 async function；Global.submit 用的是 Spider 自己的
 *   单线程 executor，Async.run 拿到 Future 后立即返回、`.get()` 阻塞的是调用线程，
 *   与 _http 回调排队在同一 executor 上不会死锁。
 *   _http 不可用（老宿主/测试台）时，httpOnce() 自动退回同步 req 并给出同步结果。
 *
 * 【v2.0.0 顺带修掉三个开箱必炸的问题】
 *   1) detail 参数：Spider.detailContent 传的是 ids.get(0)（**单个字符串**），
 *      旧代码写 detail(ids) 再取 ids[0] 只拿到第一个字符 -> 详情永远请求错 id。
 *      现统一 takeId() 兼容 string / array。
 *   2) 搜索分页：findMoreVod 的 page 参数服务端**不生效**（p1/p2/p3 完全相同），
 *      且无 total 字段、一次返回约 99 条全量 -> 改为一次取全量 + 本地分页。
 *   3) 认证链路：固定设备号在服务端**已注册**，signUp 恒返回 403「用户已经存在」，
 *      旧代码必须先吃一次 403 再 signIn。现改为先 signIn，失败再 signUp+signIn。
 *
 * 【诊断】取不到数据时返回诊断卡（含逐域名耗时/状态码/明文摘要），失败原因可回显。
 * 线路 = 清晰度（480P/720P/1080P），每集 give 播放参数；Vurl/show 里 show_type!=0 或
 * param 为空的清晰度不建线路。
 * 版本：guazi v2.8.0-20261204（指纹 BUILD=guazi-2.8.0-20261204-20）
 *
 * 【播放链路实测定案（2026-12-04 真机日志 21/23 逐条复盘）】
 * v2.4.0 的加密修复真的生效了：日志 23 的分类/详情/搜索全部 200，取址也正常。
 * 但播放仍然起不来，日志 23 把链条彻底走完了：
 *   1) 该 CDN 是阿里云 + WAF；拦截页 2268/2271 字节，文案
 *      「Invalid Request / access control configuration prevents your request」。
 *   2) 14 次 play()（11:14:47~11:15:53）里**每一次** 7 组候选头全 403
 *      （ref/refS/refW/refNS/host/ua/browser 全是同一个拦截页）=> **出口 IP 被封**，
 *      与播放头无关；本机出口同样全 403（同一张 WAF 页），换 IP 的镜像服务那几秒
 *      也拿不到（520/522/超时）=> 这台机器的出口一直在黑名单里。
 *   3) 日志里唯一真正进了播放器的一次（11:15:55，cat_毒舌影视，浏览器 UA、**不带
 *      Referer**）：m3u8 = 200 / 7444 字节、key = 200 / 16 字节，防盗链 Referer
 *      **不是必需**；随后**首分片**请求连接建立（http/1.1，另换了一个 CDN 节点）
 *      后就没有响应，日志到此终止 —— 播放器 readTimeout=15s，分片 15 秒不下 body
 *      必挂。与 App 源码里给 B 站写的兜底注释同款：缺 Referer 的「慢速滴水」反盗链。
 *   4) exo-hls-adblock 实测 manifest bytes=7444 rewritten=7444 removed=0
 *      => App 的 HLS 广告过滤没动过 manifest，分片地址原样，不是改写搞坏的。
 *   5) 第一次 3003「容器不支持」是 App 先用 ProgressiveMediaPeriod 嗅探 m3u8，
 *      它自己 retryFormat 成 application/x-mpegURL 就恢复，不是源的问题。
 *
 * 因此 v2.6.0 把「播放头自探测」升级为**链路探测**：
 *   - 探测目标从「m3u8 能不能开」升级为「**首分片能不能下**」(技能契约第 3 层)：
 *     m3u8 能开不代表能播，必须把第一个分片也取到才算通；
 *   - 候选组合**并行**发出（_http 是 enqueue 真异步），总耗时≈最慢一个，
 *     不再串行 7×12s 把 withBudget 的 30s 预算吃穿；
 *   - 探测结论按 CDN 域名缓存 10 分钟、播放地址按 id 缓存 10s：App 重试风暴
 *     每 ~3s 打一次 play()，不再每次 7 个请求打 WAF（越打越被封）；
 *   - m3u8 全 443/403 => 返回空 url + 可读诊断（换网络），不放着必然失败的地址
 *     让播放器空转；m3u8 通而分片不通 => 仍然返回 url（播放器和它的自动重取流
 *     还有机会），msg 写清楚卡在哪一级。
 */

const NAME = '瓜子';
// 版本指纹：诊断卡会原样显示，便于确认 App 实际加载的是哪一版
const BUILD = 'guazi-2.8.0-20261204-20';
// 只保留实测稳定可达的域名：并发竞速下 3 个域名的等待成本≈最慢一个，抖动域名不会拖垮整体
const HOSTS = [
  'https://apinew.uozvr.com',
  'https://api.w32z7vtd.com',
  'https://api.rmedphk.com'
];

const AES_KEY = 'OITxa5OqAYjhswxx';
// 服务端按 Python json.dumps 的风格解析明文，键值对之间要带空格，且字符串里的 \b \f 必须转义
function pyJsonStringify(obj) {
  if (obj === null) return 'null';
  if (typeof obj !== 'object') {
    if (typeof obj === 'string') return '"' + obj.replace(/[\\\"\b\f\n\r\t]/g, function (c) {
      return { '\\': '\\\\', '"': '\\"', '\b': '\\b', '\f': '\\f', '\n': '\\n', '\r': '\\r', '\t': '\\t' }[c];
    }) + '"';
    return String(obj);
  }
  if (Array.isArray(obj)) return '[' + obj.map(pyJsonStringify).join(', ') + ']';
  var parts = [];
  for (var k in obj) {
    if (Object.prototype.hasOwnProperty.call(obj, k)) parts.push('"' + k + '": ' + pyJsonStringify(obj[k]));
  }
  return '{' + parts.join(', ') + '}';
}

const AES_IV  = 'rCMNwZASNBKZ8mXV';
const OLD_KEY = 'aLFBMWpxBrIDAD1Si/KVvm41';
const UA      = 'Lavf/57.83.100';
const TIMEOUT = 5000;    // 单域名单次请求超时
const BUDGET  = 30000;   // 单次路由的总时间预算(ms)，超预算直接回诊断卡，绝不让 App 干等
const PAGE    = 30;      // 列表/搜索每页条数

const PUB_B64 = 'MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDUM5+/y8sPsWkd1/RQS64X259EUwxFXFE5HlA65MqrxnPs0JqoSRojSDy5QhwvROlaD6TwRQHKMY2OAZ6SnQeUJsChTEFIR9qUkwrs3/MVUMxjsv6JS6Oe/juclyJGTgVmDhB55EafXsD0SQYVj/QXXsxR6ewR5E2kL52yAAD4yQIDAQAB';
const SIGN_SALT = '*&zvdvdvddbfikkkumtmdwqppp?|4Y!s!2br';

const PRIV_PKCS1_PEM = '-----BEGIN RSA PRIVATE KEY-----\nMIICdgIBADANBgkqhkiG9w0BAQEFAASCAmAwggJcAgEAAoGAe6hKrWLi1zQmjTT1\nozbE4QdFeJGNxubxld6GrFGximxfMsMB6BpJhpcTouAqywAFppiKetUBBbXwYsYU\n1wNr648XVmPmCMCy4rY8vdliFnbMUj086DU6Z+/oXBdWU3/b1G0DN3E9wULRSwcK\nZT3wj/cCI1vsCm3gj2R5SqkA9Y0CAwEAAQKBgAJH+4CxV0/zBVcLiBCHvSANm0l7\nHetybTh/j2p0Y1sTXro4ALwAaCTUeqdBjWiLSo9lNwDHFyq8zX90+gNxa7c5EqcW\nV9FmlVXr8VhfBzcZo1nXeNdXFT7tQ2yah/odtdcx+vRMSGJd1t/5k5bDd9wAvYdI\nDblMAg+wiKKZ5KcdAkEA1cCakEN4NexkF5tHPRrR6XOY/XHfkqXxEhMqmNbB9U34\nsaTJnLWIHC8IXys6Qmzz30TtzCjuOqKRRy+FMM4TdwJBAJQZFPjsGC+RqcG5UvVM\niMPhnwe/bXEehShK86yJK/g/UiKrO87h3aEu5gcJqBygTq3BBBoH2md3pr/W+hUM\nWBsCQQChfhTIrdDinKi6lRxrdBnn0Ohjg2cwuqK5zzU9p/N+S9x7Ck8wUI53DKm8\njUJE8WAG7WLj/oCOWEh+ic6NIwTdAkEAj0X8nhx6AXsgCYRql1klbqtVmL8+95KZ\nK7PnLWG/IfjQUy3pPGoSaZ7fdquG8bq8oyf5+dzjE/oTXcByS+6XRQJAP/5ciy1b\nL3NhUhsaOVy55MHXnPjdcTX0FaLi+ybXZIfIQ2P4rb19mVq1feMbCXhz+L1rG8oa\nt5lYKfpe8k83ZA==\n-----END RSA PRIVATE KEY-----';

const CLASS_MAP = [
  { type_id: '1', type_name: '电影' },
  { type_id: '2', type_name: '电视剧' },
  { type_id: '4', type_name: '动漫' },
  { type_id: '3', type_name: '综艺' },
  { type_id: '64', type_name: '短剧' }
];

const FILTER_AREA = [
  { n: '全部', v: '0' }, { n: '大陆', v: '大陆' }, { n: '香港', v: '香港' },
  { n: '台湾', v: '台湾' }, { n: '美国', v: '美国' }, { n: '韩国', v: '韩国' },
  { n: '日本', v: '日本' }, { n: '英国', v: '英国' }, { n: '法国', v: '法国' },
  { n: '泰国', v: '泰国' }, { n: '印度', v: '印度' }, { n: '其他', v: '其他' }
];
const FILTER_YEAR = [
  { n: '全部', v: '0' }, { n: '2025', v: '2025' }, { n: '2024', v: '2024' },
  { n: '2023', v: '2023' }, { n: '2022', v: '2022' }, { n: '2021', v: '2021' },
  { n: '2020', v: '2020' }, { n: '2019', v: '2019' }, { n: '2018', v: '2018' },
  { n: '2017', v: '2017' }, { n: '2016', v: '2016' }, { n: '2015', v: '2015' },
  { n: '2014', v: '2014' }, { n: '2013', v: '2013' }, { n: '2012', v: '2012' },
  { n: '2011', v: '2011' }, { n: '2010', v: '2010' }, { n: '2009', v: '2009' },
  { n: '2008', v: '2008' }, { n: '2007', v: '2007' }, { n: '2006', v: '2006' },
  { n: '2005', v: '2005' }, { n: '更早', v: '2004' }
];
const FILTER_SORT = [
  { n: '最新', v: 'd_id' }, { n: '最热', v: 'd_hits' }, { n: '推荐', v: 'd_score' }
];

// 每个分类的筛选项（key/name/value 与 App 的 Filter / Value 模型一致）
const FILTERS = {};
CLASS_MAP.forEach(function (c) {
  FILTERS[c.type_id] = [
    { key: 'area', name: '地区', value: FILTER_AREA },
    { key: 'year', name: '年份', value: FILTER_YEAR },
    { key: 'sort', name: '排序', value: FILTER_SORT }
  ];
});

// 客户端可能传中文分类名 / 序号，这里统一映射成服务端认识的 type_id
const CLASS_ALIAS = {};
CLASS_MAP.forEach(function (c) { CLASS_ALIAS[c.type_name] = c.type_id; CLASS_ALIAS[c.type_id] = c.type_id; });


/* ============================== 基础工具 ============================== */

function b64ToBytes(b64) {
  var s = String(b64).replace(/-/g, '+').replace(/_/g, '/');
  var pad = s.length % 4;
  if (pad) s += '==='.slice(pad);
  var out = new Uint8Array(((s.length * 3) / 4) | 0);
  var i = 0, j = 0, len = s.length;
  var n = 0, bits = 0;
  while (len--) {
    var ch = s.charCodeAt(i++);
    if (ch > 64 && ch < 91) n = (n << 6) | (ch - 65);
    else if (ch > 96 && ch < 123) n = (n << 6) | (ch - 71);
    else if (ch > 47 && ch < 58) n = (n << 6) | (ch + 4);
    else if (ch === 43) n = (n << 6) | 62;
    else if (ch === 47) n = (n << 6) | 63;
    else continue;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[j++] = (n >> bits) & 0xff;
    }
  }
  return out.subarray(0, j);
}

function bytesToB64(bytes) {
  var s = '', i = 0, len = bytes.length;
  var tab = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  while (i + 3 <= len) {
    var n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    i += 3;
    s += tab.charAt((n >> 18) & 63) + tab.charAt((n >> 12) & 63) + tab.charAt((n >> 6) & 63) + tab.charAt(n & 63);
  }
  var rem = len - i;
  if (rem === 1) {
    var b = bytes[i];
    s += tab.charAt(b >> 2) + tab.charAt((b & 3) << 4) + '==';
  } else if (rem === 2) {
    var c = (bytes[i] << 8) | bytes[i + 1];
    s += tab.charAt(c >> 10) + tab.charAt((c >> 4) & 63) + tab.charAt((c & 15) << 2) + '=';
  }
  return s;
}

function bytesToHex(bytes) {
  var s = '', i = 0, len = bytes.length;
  var hex = '0123456789ABCDEF';
  while (i < len) { var b = bytes[i++]; s += hex.charAt((b >> 4) & 15) + hex.charAt(b & 15); }
  return s;
}

function hexToBytes(hex) {
  var s = String(hex).trim();
  var len = s.length;
  if (len % 2) return new Uint8Array(0);
  var out = new Uint8Array(len / 2);
  var i = 0, j = 0;
  while (i < len) { out[j++] = (parseInt(s.charAt(i++), 16) << 4) | parseInt(s.charAt(i++), 16); }
  return out;
}

function hexToB64(hex) {
  return bytesToB64(hexToBytes(hex));
}

function derLen(n) {
  if (n < 128) return [n];
  var b = [], x = n;
  while (x > 0) { b.unshift(x & 0xff); x = Math.floor(x / 256); }
  return [0x80 | b.length].concat(b);
}

function pkcs1ToPkcs8(pem) {
  var der = b64ToBytes(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''));
  // 自动识别：PrivateKeyInfo(PKCS#8) = SEQUENCE{INTEGER ver, SEQUENCE algId, ...}
  //           RSAPrivateKey(PKCS#1) = SEQUENCE{INTEGER ver, INTEGER n, ...}
  // der[4]=0x02 且 der[7]=0x30 → 已是 PKCS#8，直接用
  if (der.length > 8 && der[4] === 0x02 && der[7] === 0x30) return bytesToB64(der);
  // 否则把 PKCS#1 包成 PKCS#8
  var algId = [0x30,0x0d,0x06,0x09,0x2a,0x86,0x48,0x86,0xf7,0x0d,0x01,0x01,0x01,0x05,0x00];
  var octet = [0x04].concat(derLen(der.length), Array.prototype.slice.call(der));
  var content = [0x02,0x01,0x00].concat(algId, octet);
  var seq = [0x30].concat(derLen(content.length), content);
  return bytesToB64(new Uint8Array(seq));
}

var PRIV_PKCS8_B64 = pkcs1ToPkcs8(PRIV_PKCS1_PEM);

// 宿主必须提供原生加密函数（quickjs Global.java 注册）
function cryptoAvailable() {
  if (!(typeof md5X === 'function' && typeof aesX === 'function' && typeof rsaX === 'function')) return false;
  // v2.4.0：aesX 存在还不够 —— App 端可能因 mode 拼不出合法 transformation 而恒返回 ''
  return !!pickAesMode();
}

function cryptoDiag() {
  var miss = [];
  if (typeof md5X !== 'function') miss.push('md5X');
  if (typeof aesX !== 'function') miss.push('aesX');
  if (typeof rsaX !== 'function') miss.push('rsaX');
  if (miss.length) return '瓜子：当前 App 版本缺少加密原生函数(' + miss.join(',') + ')，请升级 App 到含 md5X/aesX/rsaX 的版本';
  if (!pickAesMode()) return '瓜子：当前 App 的 aesX 加密不可用（所有候选 mode 的加解密往返自检都失败），'
    + 'request_key 会是空串，服务端必然返回 400「登录信息不能为空」；请升级 App';
  return '';
}

function md5Upper(text) {
  return String(md5X(text)).toUpperCase();
}

/* ================= v2.4.0：AES mode 运行时自探测 =================
   根因（App 真机 + JVM 实测定案）：
     App 端 Crypto.aes 是 Cipher.getInstance(mode + "Padding")：
       aesX('AES/CBC', ...) -> Cipher.getInstance("AES/CBCPadding")
       -> NoSuchAlgorithmException: Invalid transformation format
       -> catch 后 return "" -> 源里 request_key 恒为空串
       -> 服务端 signIn 400「登录信息不能为空」/ signUp 403「用户已经存在」
          （与真机日志逐字一致；而 request_key 正常时 signUp 200 / signIn 200）
   能拼成合法 transformation 的是 'AES/CBC/PKCS5'（-> AES/CBC/PKCS5Padding）。
   不写死：启动时按候选逐个做「加密->解密」往返自检，第一个通的就用它，
   换别的宿主（mode 约定不同）也照样能跑。 */
var AES_MODE = '';
var AES_CANDIDATES = ['AES/CBC/PKCS5', 'AES/CBC/ISO10126', 'AES/CBC/PKCS7', 'AES/CBC'];
function pickAesMode() {
  if (AES_MODE) return AES_MODE;
  if (typeof aesX !== 'function') return '';
  var probe = 'GUAZIprobe0123';   // 16 字节，往返后必须逐字相同
  for (var i = 0; i < AES_CANDIDATES.length; i++) {
    var m = AES_CANDIDATES[i];
    try {
      var ct = aesX(m, true, probe, false, AES_KEY, AES_IV, true);
      if (!ct) continue;
      var back = aesX(m, false, ct, true, AES_KEY, AES_IV, false);
      if (back === probe) { AES_MODE = m; return m; }
    } catch (e) {}
  }
  return '';
}

function aesEncHex(text) {
  var m = pickAesMode();
  if (!m) return '';
  var b64 = aesX(m, true, text, false, AES_KEY, AES_IV, true);
  if (!b64) return '';
  return bytesToHex(b64ToBytes(b64)).toUpperCase();
}

function aesDecHex(hex, key, iv) {
  var m = pickAesMode();
  if (!m) return '';
  var b64 = hexToB64(hex);
  return aesX(m, false, b64, true, key || AES_KEY, iv || AES_IV, false);
}

function rsaEnc(text) {
  return rsaX('RSA/PKCS1', true, true, text, false, PUB_B64, true);
}

function rsaDec(b64) {
  return rsaX('RSA/PKCS1', false, false, b64, true, PRIV_PKCS8_B64, false);
}

function randomHex(n) {
  var s = '', chars = '0123456789ABCDEF';
  for (var i = 0; i < n; i++) s += chars.charAt(Math.floor(Math.random() * 16));
  return s;
}

function formEncode(obj) {
  return Object.keys(obj).map(function (k) {
    return encodeURIComponent(k) + '=' + encodeURIComponent(String(obj[k]));
  }).join('&');
}

/* ============================== 本地存储 / 尝试账本 ==============================
 * 宿主把 local 暴露为 JS 全局（Spider.java: ctx.getGlobalObject().setProperty("local", Local.class)），
 * 可跨进程保存设备标识；宿主没有 local 时自动降级为内存存储。
 */
var MEM_STORE = {};
function storeGet(k) {
  try {
    if (typeof local !== 'undefined' && local && typeof local.get === 'function') {
      var v = local.get('guazi', k);
      return (v === null || v === undefined) ? '' : String(v);
    }
  } catch (e) {}
  return MEM_STORE[k] || '';
}
function storeSet(k, v) {
  MEM_STORE[k] = String(v);
  try {
    if (typeof local !== 'undefined' && local && typeof local.set === 'function') local.set('guazi', k, String(v));
  } catch (e) {}
}

// 逐次尝试账本：每次请求记一行（阶段/域名/http/业务码/耗时/是否拿到 token）。
// 失败时整张账本进诊断卡 —— 旧版只保留最后一个错误，前面成功过也看不见，无法定位。
var LEDGER = [];
function ledgerReset() { LEDGER = []; }
function ledgerAdd(stage, host, res, ev, gotToken, ms) {
  LEDGER.push([
    String(stage || '').replace('/App/Authentication/Device/', '').replace('/App/', ''),
    String(host || '').replace('https://', ''),
    'http=' + (res && res.code ? res.code : '-'),
    'code=' + (ev && ev.code !== undefined && ev.code !== null ? ev.code : '-'),
    'ms=' + (ms !== undefined && ms !== null ? ms : '-'),
    'tok=' + (gotToken ? 'Y' : 'n'),
    String(ev && ev.msg ? ev.msg : '').slice(0, 36),
    (ev && ev.errPlain ? ('密文=' + String(ev.errPlain).slice(0, 60)) : '')
  ].join(' '));
  if (LEDGER.length > 40) LEDGER.shift();
}

function diag(msg, extra) {
  var info = extra || {};
  if (!info.ledger) info.ledger = LEDGER.slice();
  var reason = String(info.msg || info.code || '');
  if (info.stage) reason = '[' + info.stage + '] ' + reason;
  if (info.sent) reason += ' ' + info.sent;
  if (info.errPlain) reason += ' 真因=' + String(info.errPlain).slice(0, 120);
  if (info.plain) reason += ' 明文=' + String(info.plain).slice(0, 200);
  if (info.authPlain) reason += ' 明文=' + String(info.authPlain).slice(0, 200);
  if (info.deviceId) reason += ' dev=' + info.deviceId;
  if (info.upCode !== undefined && info.upCode !== null) reason += ' [signUp code=' + info.upCode + ' msg=' + info.upMsg + ']';
  if (info.ledger && info.ledger.length) reason += ' |账本:' + info.ledger.join(' ; ');
  reason += ' ' + selfCheck() + ' [' + BUILD + ']';
  info.build = BUILD;   // vod_name 在 App 侧会被截断，版本号必须放进 vod_content(JSON) 才看得见
  // v2.4.0：把「加密通道是否真的通」回显出来。下次日志若 aes='' 或 rkLen=0，
  // 说明该 App 的 aesX 仍不可用，服务端必然回 400「登录信息不能为空」。
  info.aes = AES_MODE || '(不可用)';
  info.rkLen = LAST_REQ_KEY_LEN;
  var v = {
    vod_id: 'diag',
    vod_name: ('瓜子诊断：' + reason).slice(0, 45),
    vod_pic: '',
    vod_remarks: (msg + (info.host ? ' @' + String(info.host).replace('https://', '') : '')).slice(0, 30),
    vod_content: JSON.stringify(info) + (info.trace ? ' | ' + info.trace.join(' , ') : '')
  };
  return JSON.stringify({ list: [v], page: 1, pagecount: 1, limit: 30, total: 1 });
}

function buildHeaders(host) {
  return {
    'User-Agent': UA,
    'code': 'GZ0369',
    'deviceId': DEV.deviceId,
    'lang': 'zh_cn',
    'Cache-Control': 'no-cache',
    'Content-Type': 'application/x-www-form-urlencoded',
    'Version': '2604028',
    'PackageName': 'com.ae06aebdbb.y286327f5a.ofe849883320260517',
    'Ver': '3.0.3.2',
    'api-ver': '3.0.3.2',
    'Referer': host
  };
}

/* ============================== 状态 ============================== */

var DEV = { deviceId: '', deviceKey: '' };
// 设备标识：首次运行随机生成并持久化到宿主 local，保证同一安装始终是同一台设备。
// 不再使用硬编码固定标识 —— 服务端会把 new_key 与注册时的出口绑定，
// 固定标识换到别的网络（例如手机流量）会直接 400「登录信息不能为空，请重新打开App」。
function loadDevice() {
  var id = storeGet('deviceId'), key = storeGet('deviceKey');
  if (id && key) { DEV.deviceId = id; DEV.deviceKey = key; return; }
  newDevice();
}
function newDevice() {
  DEV.deviceId = String(864150060000000 + Math.floor(Math.random() * 10000));
  DEV.deviceKey = randomHex(40);
  storeSet('deviceId', DEV.deviceId);
  storeSet('deviceKey', DEV.deviceKey);
}
var BEST_HOST = '';   // 最近一次成功的域名，后续请求优先用它
var DEADLINE = 0;     // 本次路由调用的时间预算(ms)，超预算即返回诊断卡，绝不让 App 干等
var CLOCK_SKEW = 0;   // 服务端回报 423(客户端时钟慢)时的校准偏移(秒)
// AUTH.signing：认证 Promise 的单飞锁。多个路由并发调 ensureAuth 时（例如 detail 里
// playInfo 与 Vurl/show 并发），避免重复登录触发服务端风控。
var AUTH = { token: '', tokenId: '', signing: null };
var HOME_CACHE = null;   // 首页推荐缓存，homeVod 二次打开零网络
var LAST_REQ_KEY_LEN = -1;  // v2.4.0 诊断：最近一次 buildReqBody 产出的 request_key 长度（0=加密通道坏了）


/* ============================== HTTP：_http 并发 + req 同步兜底 ============================== */

// 【v2.3.0 关键修复】把 form 串还原成对象 —— 已不再用于发请求，仅保留给诊断用。
// 原因（实测定案）：App 的 _http/req 传 {data:对象, postType:'form'} 时会走
//   Connect.getFormBody -> Json.toMap(data) -> Json.safeString(obj,key)
//      safeString 里 obj.getAsJsonPrimitive(key) 一旦抛异常就返回 ""，
//   于是 new_key / old_key / phone_type 在到达服务端时变成空串。
//   服务端对空 new_key/old_key 的返回是：
//     signUp -> 403「注册失败，用户已经存在，请以设备号登入」
//     signIn -> 400「登录信息不能为空，请重新打开App」
//   与 App 真机日志逐字一致（诊断卡账本 40 条 signUp 全 403 / signIn 全 400）。
// 旧版源一直用 {body: form串} 直发，在 App 里是能登上的；本应沿用它。
// 现在统一改回 body 直发（Connect.getPostBody 的 body 分支：
//   RequestBody.create(req.getBody(), MediaType.get(content-Type))，
//   字节原样送出，不过 Json.toMap/FormBody，字段一个都不会丢）。
function formToObj(bodyStr) {
  var obj = {};
  var parts = String(bodyStr || '').split('&');
  for (var i = 0; i < parts.length; i++) {
    var kv = parts[i];
    if (!kv) continue;
    var p = kv.indexOf('=');
    var k = p < 0 ? kv : kv.slice(0, p);
    var v = p < 0 ? '' : kv.slice(p + 1);
    try { k = decodeURIComponent(k); v = decodeURIComponent(v); } catch (e) {}
    obj[k] = v;
  }
  return obj;
}

// 归一化回调 / 同步返回的对象，保证 {code,headers,content} 三件套齐全
function normRes(res, mode) {
  if (res && typeof res === 'object') {
    return { code: res.code, headers: res.headers || {}, content: (res.content === undefined || res.content === null) ? '' : res.content, mode: res.mode || mode };
  }
  return { code: '', headers: {}, content: '', mode: mode };
}

/**
 * 单次 POST。优先走 _http(url,{...,complete}) -> OkHttp enqueue()，真异步、可并发；
 * _http 不存在时退回同步 req()（阻塞执行，语义与 App 一致），结果包成已决 Promise。
 * 无论成功失败 complete 都会被调用（Connect.success / Connect.error），所以 Promise 一定 resolve；
 * 再加一层 setTimeout 保险，防止个别宿主回调丢失导致整条路由悬挂。
 */
function httpOnce(url, bodyStr, headers, ms, mode) {
  var timeout = ms || TIMEOUT;
  return new Promise(function (resolve) {
    var done = false, timer = 0;
    function finish(res) {
      if (done) return;
      done = true;
      if (timer) { try { clearTimeout(timer); } catch (e) {} }
      try { resolve(normRes(res, mode)); } catch (e) {}
    }
    try {
      if (typeof _http === 'function') {
        timer = setTimeout(function () { finish({ code: '', headers: {}, content: '' }); }, timeout + 2000);
        // 【v2.3.0】只用 body 直发 form 串；绝不传 data/postType。
        // headers 里必须带 Content-Type: application/x-www-form-urlencoded，
        // 否则 Connect.getPostBody 取不到 contentType 会退化成空 body
        // （RequestBody.create(new byte[0])）——那正是服务端报
        // 「登录信息不能为空」的另一种成因。
        var opts = { method: 'post', headers: headers, timeout: timeout, body: bodyStr };
        opts.complete = function (res) { finish(res); };
        _http(url, opts);
        return; // 同步返回 null，结果从 complete 回来
      }
    } catch (e) { /* 落到同步兜底 */ }
    try {
      // 【v2.3.0】同步兜底同样用 body 直发（与旧版可用源一致）
      var r = req(url, { method: 'post', headers: headers, body: bodyStr, timeout: timeout });
      finish(r);
    } catch (e2) {
      // 极老宿主只认 data 形式时，再退一步用对象表单
      try { var r2 = req(url, { method: 'post', headers: headers, data: formToObj(bodyStr), postType: 'form', timeout: timeout }); finish(r2); }
      catch (e3) { finish({ code: '', headers: {}, content: '' }); }
    }
  });
}

/**
 * 单次 GET（用于播放前探测 CDN 是否放行）。语义与 httpOnce 相同：
 * 优先 _http 真异步，退回同步 req；结果形状 {code,headers,content}。
 */
function httpGet(url, headers, ms) {
  var timeout = ms || 15000;
  return new Promise(function (resolve) {
    var done = false, timer = 0;
    function finish(res) {
      if (done) return;
      done = true;
      if (timer) { try { clearTimeout(timer); } catch (e) {} }
      try { resolve(normRes(res, 'get')); } catch (e) {}
    }
    try {
      if (typeof _http === 'function') {
        timer = setTimeout(function () { finish({ code: '', headers: {}, content: '' }); }, timeout + 2000);
        var opts = { method: 'get', headers: headers || {}, timeout: timeout };
        opts.complete = function (res) { finish(res); };
        _http(url, opts);
        return;
      }
    } catch (e) { /* 落到同步兜底 */ }
    try {
      finish(req(url, { method: 'get', headers: headers || {}, timeout: timeout }));
    } catch (e2) { finish({ code: '', headers: {}, content: '' }); }
  });
}

function bodyProbe(bodyStr) {
  try {
    var m = /(^|&)token=([^&]*)/.exec(bodyStr || '');
    if (!m) return 'token=<absent>';
    var v = decodeURIComponent(m[2] || '');
    return 'token.len=' + v.length + ' token.head=' + v.slice(0, 12);
  } catch (e) { return 'token=?err'; }
}

// 逐域名并发竞速：全部同时发出去，第一个解出业务数据的立即算成功；
// 全都失败时返回最后一个真实错误（带上每个域名的耗时/状态码，供诊断卡显示）。
// 逐域名【串行】降级 + 风控退避。
// 实测结论（重要）：服务端对同一设备/IP 有频率风控，请求量累积到阈值后，
// 所有域名会同时返回 code=404（业务接口）或 400「登录信息不能为空」（认证接口）。
// 早先每个请求都并发打 3 个域名，会把请求量放大 3 倍，极易触发风控 —— App 里表现就是
// 「打开几页后开始 404 / 登录信息为空」。因此改成：默认只打一个域名，失败才换下一个。
function raceApi(path, bodyStr, ms, onlyHost) {
  if (DEADLINE && Date.now() > DEADLINE - 1500) {
    return Promise.resolve({ ok: false, code: 'timeout', msg: '请求超出时间预算', stage: path, sent: bodyProbe(bodyStr) });
  }
  var hosts = pickHosts(onlyHost).slice(0, 2);   // 串行降级最多试 2 个域名
  var idx = 0, lastErr = null, fenced = 0;

  function attempt(h) {
    var t0 = Date.now();
    return httpOnce(h + path, bodyStr, buildHeaders(h), ms, 'form').then(function (res) {
      var ev = evaluate(res, h, path, bodyStr, h.replace('https://', '') + '=' + (Date.now() - t0) + 'ms/' + (res.code || 'null') + '(form)');
      ledgerAdd(path, h, res, ev, !!(ev && ev.ok), Date.now() - t0);
      return ev;
    }).catch(function (e) {
      var ev = { ok: false, code: 'net', msg: String(e && e.message || e), host: h, stage: path, trace: [], sent: bodyProbe(bodyStr) };
      ledgerAdd(path, h, null, ev, false, Date.now() - t0);
      return ev;
    });
  }

  function step() {
    if (idx >= hosts.length) {
      return Promise.resolve(lastErr || { ok: false, code: 'net', msg: '全部域名无响应', stage: path, sent: bodyProbe(bodyStr) });
    }
    var h = hosts[idx++];
    return attempt(h).then(function (ev) {
      if (ev && ev.ok) { BEST_HOST = h; return ev; }
      lastErr = ev;
      // 风控类错误：退避后原域名再试一次（短时限流通常能扛过去），
      // 避免「立刻换域名/重登」把请求量进一步打爆。
      if (isFenced(ev) && fenced < 1 && (!DEADLINE || Date.now() < DEADLINE - 3000)) {
        fenced++;
        return delay(1300).then(function () { return attempt(h).then(function (ev2) {
          ledgerAdd(path, h, null, ev2, !!(ev2 && ev2.ok), 0);
          if (ev2 && ev2.ok) { BEST_HOST = h; return ev2; }
          lastErr = ev2;
          return step();
        }); });
      }
      return step();
    });
  }
  return step();
}

// 风控识别：404（服务端统一拒绝）/「登录信息不能为空」/「频繁」等。
// 注意：403「用户已经存在」是 signUp 的正常业务结果，不能当风控。
function isFenced(ev) {
  if (!ev) return false;
  var c = String(ev.code === undefined || ev.code === null ? '' : ev.code);
  var m = String(ev.msg || '');
  if (c === '404') return true;
  if (m.indexOf('登录信息不能为空') >= 0 || m.indexOf('频繁') >= 0 || m.indexOf('too many') >= 0) return true;
  return false;
}

function delay(ms) {
  return new Promise(function (resolve) {
    try { setTimeout(resolve, ms); } catch (e) { resolve(); }
  });
}

function pickHosts(onlyHost) {
  if (onlyHost) return [onlyHost];
  if (BEST_HOST) {
    var rest = HOSTS.filter(function (x) { return x !== BEST_HOST; });
    return [BEST_HOST].concat(rest);
  }
  return HOSTS.slice();
}

// 串行降级：最多试 2 个域名（避免一次请求打满全部域名）

// 判定单次响应：200 且有密文 -> 解密拿业务明文；否则给出可读错误
function evaluate(res, host, path, bodyStr, traceLine) {
  var trace = [traceLine];
  try {
    if (res && res.code && res.content) {
      var rj = JSON.parse(res.content);
      if (rj && rj.code === 200 && rj.data && rj.data.response_key && rj.data.keys) {
        var payload = decryptPayload(rj);
        if (payload) return { ok: true, data: payload, host: host, trace: trace };
        return { ok: false, code: 'decrypt', msg: '响应解密失败', host: host, trace: trace, stage: path, sent: bodyProbe(bodyStr) };
      }
      if (rj) {
        if (rj.code === 423) CLOCK_SKEW = 0;
        // 失败响应同样是密文信封：一并解密，真实原因往往只在密文里
        var errPlain = '';
        try { if (rj.data && rj.data.response_key && rj.data.keys) errPlain = decryptRaw(rj); } catch (e) {}
        return { ok: false, code: rj.code, msg: rj.msg || rj.message || '', host: host, trace: trace, stage: path, sent: bodyProbe(bodyStr), plain: plainOf(rj), errPlain: errPlain };
      }
    }
    return { ok: false, code: 'net', msg: '域名无响应(' + String(host).replace('https://', '') + ')', host: host, trace: trace, stage: path, sent: bodyProbe(bodyStr) };
  } catch (e) {
    return { ok: false, code: 'parse', msg: String(e && e.message || e), host: host, trace: trace, stage: path, sent: bodyProbe(bodyStr) };
  }
}

// 解开响应密文信封（服务端每次响应都会换一组 key/iv，必须用响应里带的那组）
function decryptRaw(rj) {
  try {
    var d = (rj && rj.data) || {};
    var kj = JSON.parse(rsaDec(d.keys));
    return aesDecHex(d.response_key, kj.key, kj.iv);
  } catch (e) {
    return '';
  }
}

function decryptPayload(rj) {
  try {
    var plain = decryptRaw(rj);
    return plain ? JSON.parse(plain) : null;
  } catch (e) {
    return null;
  }
}

function plainOf(r) {
  try {
    if (!r) return '';
    var p = (r.data !== undefined && r.data !== null) ? r.data : r;
    return JSON.stringify(p).slice(0, 500);
  } catch (e) { return ''; }
}

/* ============================== 认证 ============================== */

// 客户端时钟与服务端偏差时服务端回报 423，这里自动重试一次
function raceRetry(path, params, onlyHost) {
  return raceApi(path, buildReqBody(params), TIMEOUT, onlyHost).then(function (r) {
    if (r && r.code === 423 && CLOCK_SKEW !== 0) {
      CLOCK_SKEW = 0;
      return raceApi(path, buildReqBody(params), TIMEOUT, onlyHost);
    }
    return r;
  });
}

function pickToken(r) {
  if (!r || !r.ok) return '';
  var a = r.data || r;
  if (a && a.token) return String(a.token);
  if (r && r.token) return String(r.token);
  // 递归扫描任意层级，确保兼容服务端明文结构差异
  var stack = [r], seen = 0;
  while (stack.length && seen < 300) {
    var cur = stack.shift(); seen++;
    if (!cur || typeof cur !== 'object') continue;
    for (var k in cur) {
      if (!Object.prototype.hasOwnProperty.call(cur, k)) continue;
      var v = cur[k];
      if (k === 'token' && (typeof v === 'string' || typeof v === 'number') && v !== '') return String(v);
      if (v && typeof v === 'object') stack.push(v);
    }
  }
  return '';
}

function pickUid(r) {
  if (!r) return '';
  var a = r.data || r;
  if (a && a.app_user_id) return String(a.app_user_id);
  var stack = [r], seen = 0;
  while (stack.length && seen < 300) {
    var cur = stack.shift(); seen++;
    if (!cur || typeof cur !== 'object') continue;
    for (var k in cur) {
      if (!Object.prototype.hasOwnProperty.call(cur, k)) continue;
      var v = cur[k];
      if (k === 'app_user_id' && v !== '' && v !== null) return String(v);
      if (v && typeof v === 'object') stack.push(v);
    }
  }
  return '';
}

function selfCheck() {
  var issues = [];
  if (!DEV.deviceId || !DEV.deviceKey) issues.push('DEV未初始化');
  if (!SIGN_SALT) issues.push('SIGN_SALT缺失');
  if (!AES_KEY || !AES_IV) issues.push('AES常量缺失');
  if (!PRIV_PKCS8_B64 || !PUB_B64) issues.push('RSA密钥缺失');
  if (typeof md5X !== 'function') issues.push('md5X缺失');
  if (typeof aesX !== 'function') issues.push('aesX缺失');
  if (typeof rsaX !== 'function') issues.push('rsaX缺失');
  if (typeof req !== 'function' && typeof _http !== 'function') issues.push('无HTTP函数');
  return issues.length ? ('自检异常:' + issues.join(',')) : '自检OK';
}

// 认证：对齐已实测可用的参考实现（每安装一台持久化随机设备 → 先 signUp → 再 signIn → 最后 refresh）。
// 实测得出的三条硬约束：
//   1) 多个域名共用同一后端数据库，并发注册同一个 new_key 会出现「一边注册成功、一边已存在」的分裂响应；
//      因此认证阶段按域名【串行】尝试、命中即停，只有业务接口才用并发竞速。
//   2) signUp 对新设备直接返回 token；403「用户已经存在」说明设备已注册，直接转 signIn 即可。
//   3) signIn 对已注册设备返回 200；对未注册设备返回 400「登录信息不能为空」，此时应先 signUp。
function authByHosts(path, params, hosts) {
  var i = 0, last = null;
  function step() {
    if (i >= hosts.length) return Promise.resolve(last);
    var h = hosts[i++];
    return raceRetry(path, params, h).then(function (r) {
      last = r;
      if (r && r.ok) return r;
      return step();
    }, function () { return step(); });
  }
  return step();
}

function doAuth() {
  return Promise.resolve().then(function () {
    if (!cryptoAvailable()) return { ok: false, code: 'nocrypto', msg: cryptoDiag() };
    if (!DEV.deviceId || !DEV.deviceKey) loadDevice();
    if (!DEV.deviceId || !DEV.deviceKey) return { ok: false, code: 'nodev', msg: '设备标识未初始化', stage: 'ensureAuth', ledger: LEDGER.slice() };
    var upErr = null, inErr = null;
    var signUpP = { new_key: DEV.deviceKey, old_key: OLD_KEY, phone_type: 1, code: '' };
    var signInP = { new_key: DEV.deviceKey, old_key: OLD_KEY };
    return authByHosts('/App/Authentication/Device/signUp', signUpP, HOSTS).then(function (r) {
      if (r && r.ok && pickToken(r)) return r;
      upErr = r;
      // signUp 失败（多为 403 已存在）→ 设备已注册，改走 signIn
      return authByHosts('/App/Authentication/Device/signIn', signInP, HOSTS).then(function (r2) {
        if (r2 && r2.ok && pickToken(r2)) return r2;
        inErr = r2;
        // 只有「设备未注册(400)」才值得换一台全新设备重来：此时旧设备根本没注册上。
        // 其余失败（404 风控 / 网络故障）换设备也没用，只会把请求量放大、加重风控。
        if (!r2 || String(r2.code) !== '400') return r2;
        newDevice();
        signUpP = { new_key: DEV.deviceKey, old_key: OLD_KEY, phone_type: 1, code: '' };
        signInP = { new_key: DEV.deviceKey, old_key: OLD_KEY };
        return authByHosts('/App/Authentication/Device/signUp', signUpP, HOSTS).then(function (r3) {
          if (r3 && r3.ok && pickToken(r3)) return r3;
          upErr = r3;
          return authByHosts('/App/Authentication/Device/signIn', signInP, HOSTS).then(function (r4) {
            return (r4 && r4.ok && pickToken(r4)) ? r4 : (r4 || r3);
          });
        });
      });
    }).then(function (rf) {
      if (!rf || !rf.ok || !pickToken(rf)) {
        return { ok: false, code: (rf && rf.code) || 'auth', msg: (rf && rf.msg) || '认证失败',
          host: rf && rf.host, trace: rf && rf.trace, stage: (rf && rf.stage) || 'auth',
          upCode: upErr && upErr.code, upMsg: upErr && upErr.msg, upTrace: upErr && upErr.trace,
          authPlain: plainOf(rf), deviceId: DEV.deviceId, ledger: LEDGER.slice() };
      }
      AUTH.token = pickToken(rf);
      AUTH.tokenId = pickUid(rf);
      if (!AUTH.token) {
        return { ok: false, code: 'notoken', msg: '认证响应中没有 token 字段', host: rf && rf.host,
          trace: rf && rf.trace, stage: (rf && rf.stage) || 'auth', authPlain: plainOf(rf),
          deviceId: DEV.deviceId, ledger: LEDGER.slice() };
      }
      // 与服务端 App 一致：登录后再 refresh 一次，用最新 token 访问业务接口
      return raceRetry('/App/Authentication/Authenticator/refresh', {}).then(function (r3) {
        var t3 = pickToken(r3);
        if (t3) {
          AUTH.token = t3;
          var u3 = pickUid(r3);
          if (u3) AUTH.tokenId = u3;
        }
        return { ok: true };
      }, function () { return { ok: true }; });
    });
  });
}

function ensureAuth() {
  if (AUTH.token && AUTH.tokenId) return Promise.resolve({ ok: true });
  if (AUTH.signing) return AUTH.signing;
  var p = doAuth().then(function (r) { AUTH.signing = null; return r; }, function (e) {
    AUTH.signing = null;
    return { ok: false, code: 'auth', msg: String(e && e.message || e), stage: 'ensureAuth' };
  });
  AUTH.signing = p;
  return p;
}

function buildReqBody(params) {
  var t = String(Math.floor(Date.now() / 1000) + CLOCK_SKEW);
  var rk = aesEncHex(pyJsonStringify(params));
  var keys = rsaEnc(pyJsonStringify({ iv: AES_IV, key: AES_KEY }));
  var sign = md5Upper('token_id=,token=' + AUTH.token + ',phone_type=1,request_key=' + rk + ',app_id=1,time=' + t + ',keys=' + keys + SIGN_SALT);
  LAST_REQ_KEY_LEN = String(rk).length;   // v2.4.0 诊断用：request_key 实际长度
  return formEncode({
    token: AUTH.token,
    token_id: '',
    phone_type: '1',
    time: t,
    phone_model: 'xiaomi-25031',
    keys: keys,
    request_key: rk,
    signature: sign,
    app_id: '1',
    ad_version: '1'
  });
}

// 是否认证类错误（token 失效/需要重新登录），命中就重置登录态重试一次
function isAuthErr(r) {
  if (!r || r.ok) return false;
  var c = String(r.code || '');
  if (c !== '301' && c !== '403') return false;
  return /token|登录|登入|认证|授权|auid|重新打开/i.test(String(r.msg || ''));
}

function apiRequest(path, params, onlyHost) {
  if (!cryptoAvailable()) return Promise.resolve({ ok: false, code: 'nocrypto', msg: cryptoDiag() });
  return ensureAuth().then(function (au) {
    if (!au || !au.ok) return au || { ok: false, code: 'auth', msg: '认证失败', stage: 'ensureAuth' };
    return raceRetry(path, params, onlyHost).then(function (r) {
      if (isAuthErr(r)) {
        AUTH.token = ''; AUTH.tokenId = '';
        return ensureAuth().then(function (au2) {
          if (!au2 || !au2.ok) return au2 || { ok: false, code: 'auth', msg: '重新认证失败', stage: 'reauth' };
          return raceRetry(path, params, onlyHost);
        });
      }
      // 服务端可能自动续期 token（响应带新 token 但非业务数据），更新后照常用
      var rt = r.data || r;
      if (rt && rt.token && !expectKey(params, path)) {
        AUTH.token = String(rt.token);
        if (rt.app_user_id) AUTH.tokenId = rt.app_user_id;
      }
      return r;
    });
  });
}

// 判断本次请求的响应是否应含业务字段（不含则视为 token 续期响应）
function expectKey(params, path) {
  if (path.indexOf('Authenticator') >= 0 || path.indexOf('/signUp') >= 0 || path.indexOf('/signIn') >= 0) return true;
  if (path.indexOf('IndexList') >= 0) return !!params.tid;
  if (path.indexOf('findMoreVod') >= 0) return !!params.keywords;
  if (path.indexOf('playInfo') >= 0) return !!params.vod_id;
  if (path.indexOf('Vurl/show') >= 0) return !!params.vod_d_id;
  if (path.indexOf('showOne') >= 0) return !!params.vurl_id;
  return false;
}

// 给整条路由套时间预算：超预算直接回诊断卡，不让 App 一直转圈
function withBudget(work, label) {
  // 预算由本函数统一管理和计时：进来就重置截止点，避免外层路由的旧 deadline 把
  // 本次调用的预算压到 1.5s（HomeVod/Category 各设一次 DEADLINE 会互相踩）
  DEADLINE = Date.now() + BUDGET;
  var left = BUDGET;
  return new Promise(function (resolve) {
    var done = false;
    var timer = setTimeout(function () {
      if (done) return;
      done = true;
      resolve(diag(label + '超时', { code: 'budget', msg: '超出时间预算(' + left + 'ms)', stage: label }));
    }, left);
    Promise.resolve(work()).then(function (v) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(v);
    }, function (e) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(diag(label + '异常', { code: 'ex', msg: String(e && e.message || e), stage: label }));
    });
  });
}


/* ============================== Vod 转换 ============================== */

function toVod(item) {
  var continu = parseInt(item.vod_continu || 0, 10);
  var remarks = continu === 0 ? '电影' : (item.new_continue || ('更新至' + continu + '集'));
  if (item.vod_scroe) remarks += ' · ' + item.vod_scroe + '分';
  return {
    vod_id: String(item.vod_id || ''),
    vod_name: String(item.vod_name || ''),
    vod_pic: String(item.vod_pic || ''),
    vod_remarks: remarks,
    vod_year: String(item.vod_year || '').slice(0, 4),
    vod_area: String(item.vod_area || ''),
    vod_actor: String(item.vod_actor || ''),
    vod_director: String(item.vod_directed || item.vod_director || ''),
    vod_content: String(item.vod_use_content || item.vod_content || '').trim()
  };
}

function toVodFromDetail(v) {
  var continu = parseInt(v.vod_continu || 0, 10);
  var remarks = continu === 0 ? '电影' : (v.new_continue || ('更新至' + continu + '集'));
  if (v.vod_scroe) remarks += ' · ' + v.vod_scroe + '分';
  return {
    vod_id: String(v.vod_id || ''),
    vod_name: String(v.vod_name || ''),
    vod_pic: String(v.vod_pic || ''),
    vod_remarks: remarks,
    vod_year: String(v.vod_year || '').slice(0, 4),
    vod_area: String(v.vod_area || ''),
    vod_actor: String(v.vod_actor || ''),
    vod_director: String(v.vod_director || ''),
    vod_content: String(v.vod_use_content || '').trim()
  };
}


/* ============================== 路由（async：_http 并发 + Promise） ============================== */

// Spider.detailContent 传的是 ids.get(0)（单个字符串），老代码 detail(ids) 再取 ids[0]
// 只会拿到第一个字符。这里同时兼容 string / array / 带 / 后缀的 id。
function takeId(id) {
  var raw = id;
  if (Array.isArray(raw)) raw = raw.length ? raw[0] : '';
  if (raw && typeof raw === 'object') raw = raw.id || raw.vod_id || '';
  raw = String(raw === undefined || raw === null ? '' : raw).trim();
  return raw.split('/')[0].trim();
}

function normalizeTid(tid) {
  var t = String(tid === undefined || tid === null ? '' : tid).trim();
  if (!t) return '1';
  if (CLASS_ALIAS[t]) return CLASS_ALIAS[t];
  var m = /(\d+)/.exec(t);
  return m ? m[1] : '1';
}

function pageOf(pg) {
  var n = parseInt(pg === undefined || pg === null ? '1' : String(pg), 10);
  return (n > 0 && isFinite(n)) ? n : 1;
}

function init(extend) {
  return '';
}

function home(filter) {
  return JSON.stringify({ class: CLASS_MAP, filters: FILTERS });
}

// 首页推荐：用最新电影的第一页顶上，失败只影响推荐位、不影响分类
async function homeVod() {
  if (HOME_CACHE) return HOME_CACHE;
  try {
    var r = await apiRequest('/App/IndexList/indexList', { area: '0', year: '0', pageSize: String(PAGE), sort: 'd_id', page: '1', tid: '1' });
    if (!r || !r.ok) return JSON.stringify({ list: [] });
    var vods = ((r.data && r.data.list) || []).map(toVod);
    HOME_CACHE = JSON.stringify({ list: vods });
    return HOME_CACHE;
  } catch (e) {
    return JSON.stringify({ list: [] });
  }
}

async function category(tid, pg, filter, extend) {
  return withBudget(async function () {
    var ex = extend || {};
    var page = pageOf(pg);
    var body = {
      area: ex.area || ex.type || '0',
      year: ex.year || '0',
      pageSize: String(PAGE),
      sort: ex.sort || 'd_id',
      page: String(page),
      tid: normalizeTid(tid)
    };
    var r = await apiRequest('/App/IndexList/indexList', body);
    if (!r || !r.ok) return diag('分类加载失败', r);
    var list = (r.data && r.data.list) || [];
    var vods = list.map(toVod);
    var total = parseInt((r.data && r.data.total) || 0, 10);
    var pagecount = total > 0 ? Math.max(1, Math.ceil(total / PAGE)) : (vods.length ? page + 1 : 1);
    return JSON.stringify({ page: page, pagecount: pagecount, limit: PAGE, total: total || vods.length, list: vods });
  }, '分类');
}

async function detail(id) {
  return withBudget(async function () {
    var vid = takeId(id);
    if (!vid) return JSON.stringify({ list: [] });
    var now = String(Math.floor(Date.now() / 1000));
    // 两个请求没有依赖，并发发出去省一整轮往返
    var res = await Promise.all([
      apiRequest('/App/IndexPlay/playInfo', { token_id: AUTH.tokenId, vod_id: vid, mobile_time: now, token: AUTH.token }),
      apiRequest('/App/Resource/Vurl/show', { vurl_cloud_id: '2', vod_d_id: vid })
    ]);
    var r1 = res[0], r2 = res[1];
    if (!r1 || !r1.ok || !r1.data || !r1.data.vodInfo) return diag('详情加载失败', r1);
    if (!r2 || !r2.ok) return diag('剧集加载失败', r2);

    var episodes = (r2.data && r2.data.list) || [];
    // 按清晰度归集：{ '1080': { '01' : param, ... }, ... }
    // 只收 play 里 param 非空且 show_type==='0' 的清晰度（480/720 常是空 param）
    var resMap = {};
    episodes.forEach(function (ep) {
      var play = ep.play || {};
      Object.keys(play).forEach(function (res) {
        var p = play[res];
        if (!p || !p.param || String(p.show_type) !== '0') return;
        if (!resMap[res]) resMap[res] = {};
        resMap[res][String(ep.title || '')] = String(p.param);
      });
    });

    var fromArr = [], urlArr = [];
    var order = ['480', '720', '1080', '2160', '4K'];
    order.forEach(function (res) {
      var map = resMap[res];
      if (!map) return;
      var names = Object.keys(map);
      if (!names.length) return;
      // 集数按数值排序，避免 '10' 排在 '2' 前面
      names.sort(function (a, b) {
        var na = parseInt(a, 10), nb = parseInt(b, 10);
        if (isFinite(na) && isFinite(nb)) return na - nb;
        return a < b ? -1 : (a > b ? 1 : 0);
      });
      var parts = names.map(function (n) { return '第' + n + '集$' + map[n]; });
      fromArr.push('瓜子' + res + 'P');
      urlArr.push(parts.join('#'));
    });

    var vod = toVodFromDetail(r1.data.vodInfo);
    vod.vod_play_from = fromArr.join('$$$');
    vod.vod_play_url = urlArr.join('$$$');
    return JSON.stringify({ list: [vod] });
  }, '详情');
}

// findMoreVod 的 page 参数服务端不生效，且不返回 total：一次取全量 + 本地分页
async function search(key, quick, pg) {
  return withBudget(async function () {
    var kw = String(key === undefined || key === null ? '' : key).trim();
    if (!kw) return JSON.stringify({ page: 1, pagecount: 1, limit: PAGE, total: 0, list: [] });
    var page = pageOf(pg);
    var r = await apiRequest('/App/Index/findMoreVod', { keywords: kw, order_val: '1', page: '1' });
    if (!r || !r.ok) return diag('搜索失败', r);
    var all = (r.data && r.data.list) || [];
    var total = all.length;
    if (!total) {
      // 明确区分「真没有」与「请求失败」：无结果给空列表而不是诊断卡
      return JSON.stringify({ page: page, pagecount: 1, limit: PAGE, total: 0, list: [] });
    }
    var pagecount = Math.max(1, Math.ceil(total / PAGE));
    if (page > pagecount) return JSON.stringify({ page: page, pagecount: pagecount, limit: PAGE, total: total, list: [] });
    var vods = all.slice((page - 1) * PAGE, page * PAGE).map(toVod);
    return JSON.stringify({ page: page, pagecount: pagecount, limit: PAGE, total: total, list: vods });
  }, '搜索');
}

// 从 m3u8 URL 提取有效期（第 2 段 YYYYMMDDHHMMSS），服务端多节点时钟有偏差
function urlExpiry(url) {
  var m = String(url).match(/^https?:\/\/[^/]+\/[^/]+\/(\d{14})\//);
  if (!m) return 0;
  var s = m[1];
  var y = +s.slice(0, 4), mo = +s.slice(4, 6), d = +s.slice(6, 8);
  var h = +s.slice(8, 10), mi = +s.slice(10, 12), se = +s.slice(12, 14);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return 0;
  // 该时戳是服务端当地(UTC+8)墙上时间，换算成 UTC 秒需减 8 小时
  return Math.floor(Date.UTC(y, mo - 1, d, h, mi, se) / 1000) - 8 * 3600;
}

/* ==================================================================
 * v2.6.0 播放链路：取址 -> 链路探测(m3u8 + 首分片) -> 返回播放头
 * ------------------------------------------------------------------
 * 依据见文件头【播放链路实测定案】。要点：
 *  - 探测与播放器同进程同出口，所见即所得（App 里没有第二个出口可用）；
 *  - 候选组合并行发出（_http 是 OkHttp enqueue 真异步），总耗时≈最慢一个；
 *  - 结论按 CDN 域名缓存 10 分钟；播放地址按 id 缓存 10s，吸收 App 每 ~3s
 *    一次的重试风暴（日志 23 里 66 秒打了 14 次 play，每次 7 个请求打 WAF，
 *    越打越被封）。
 * ================================================================== */
const PLAY_FMT       = 'application/x-mpegURL';   // media3 的 HLS 常量；'application/vnd.apple.mpegurl' 不在识别表里
const PLAY_URL_TTL   = 10000;     // 同一 id 的播放地址缓存(ms)
const PLAY_PROBE_TTL = 600000;    // 探测结论缓存(ms，按 CDN 域名)
const PLAY_BLOCK_TTL = 30000;     // 「出口被封」结论缓存(ms)：短一点，用户换网络后能尽快重探
const SPEC_REFERER   = 'http://WJiZxLXA2.com/';   // 规格文档/原始可用实现的防盗链 Referer
// v2.6.1：CDN 的「访问控制」是按**访问路径族**配的，不同族（decry/… 与 20211122/uploading/…、
// 不同清晰度）命中的是不同规则。原参数那族被拦时，换族再试一次。
const ALT_VARIANTS   = [
  { dt: '4', rs: '', tag: 'uploading' },   // 20211122/uploading/index.m3u8（老路径族）
  { dt: '5', rs: '', tag: 'decry5' },      // decry 族（另一节点）
  { dt: '',  rs: '720', tag: '720p' }      // 同族降清晰度
];
const BROWSER_UA     = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
var PLAY_URL_CACHE   = {};   // id  -> {res, ts}
var PROBE_NOTE       = '';   // 探测结论只用于挑线路/挑头；App 契约：有 url 时 msg 必须为空
var PLAY_PROBE_CACHE = {};  // CDN 域名 -> {header, verdict, rows, ts}

// 把 m3u8 里的相对地址拼成绝对地址（App 的 QuickJS 没有 URL 构造器，自己拼）。
// 注意 base 可能带查询串：目录要取 **问号之前** 最后一个 '/'，不能把 ? 当目录边界，
// 否则会拼出 'index.m3u8?seg.ts' 这种把分片粘到清单名后面的地址。
function absUrl(u, base) {
  u = String(u || '').trim();
  if (/^https?:\/\//i.test(u)) return u;
  if (!u) return '';
  try {
    var si = base.indexOf('://');
    if (si < 0) return u;
    si += 3;
    var slash = base.indexOf('/', si);          // 域名后第一个 /
    if (slash < 0) return u;                     // 没有路径，无从拼
    var q = base.indexOf('?', slash);
    var dirEnd = (q < 0) ? base.lastIndexOf('/') : base.lastIndexOf('/', q);
    if (dirEnd < slash) dirEnd = slash - 1;       // 目录就在根
    if (u.charAt(0) === '/') return base.slice(0, slash) + u;
    return base.slice(0, dirEnd + 1) + u;
  } catch (e) { return u; }
}

// 从非 200 的响应体里抠出一句人话（阿里云 WAF 拦截页是 HTML，里面有一句原因）。
// App 的 QuickJS 没有 DOMParser，用正则剥标签后取「The following error was encountered」
// 之后到句子结束的第一段文字；取不到就退回首句可见文本。
function errPageBrief(body) {
  try {
    var t = String(body || '').replace(/<script[\s\S]*?<\/script>/gi, ' ')
                            .replace(/<style[\s\S]*?<\/style>/gi, ' ')
                            .replace(/<[^>]*>/g, ' ')
                            .replace(/&nbsp;/g, ' ')
                            .replace(/&/g, '&')
                            .replace(/"/g, '"')
                            .replace(/[ \t]+/g, ' ')
                            .replace(/\n{2,}/g, '\n')
                            .trim();
    var m = /The following error was encountered[\s\S]{0,80}/i.exec(t);
    if (m) return m[0].replace(/[\s]+/g, ' ').trim().slice(0, 120);
    var m2 = /(Invalid Request|access control|denied|Forbidden|token|expir|signature|Referer)/i.exec(t);
    if (m2) {
      var i = Math.max(0, m2.index - 40);
      return t.slice(i, i + 130).replace(/[\s]+/g, ' ').trim();
    }
    return t.slice(0, 110).replace(/[\s]+/g, ' ').trim();
  } catch (e) { return ''; }
}

// 从 m3u8 正文里取第一个分片 URI（跳过 #EXTINF/#EXT-X-* 行）
function firstSegment(body, baseUrl) {
  var lines = String(body || '').split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) {
    var l = lines[i].replace(/^\s+|\s+$/g, '');
    if (!l || l.charAt(0) === '#') continue;
    return absUrl(l, baseUrl);
  }
  return '';
}

// 一次探测：并行取 m3u8 -> 谁 200 就再并行取它的首分片。
// 返回 {header, verdict(ok|seg-bad|blocked), rows}
function probePlay(url) {
  var host = '';
  try {
    var si = url.indexOf('://');
    var rest = si < 0 ? url : url.slice(si + 3);
    host = rest.split('/')[0].toLowerCase();
  } catch (e) {}
  var now = Date.now();
  var cached = PLAY_PROBE_CACHE[host];
  if (cached && now - cached.ts < (cached.ttl || PLAY_PROBE_TTL)) return Promise.resolve(cached);

  var cands = [
    { n: 'spec',    h: { 'User-Agent': UA,          'Referer': SPEC_REFERER } },
    { n: 'browser', h: { 'User-Agent': BROWSER_UA,  'Referer': SPEC_REFERER } },
    { n: 'uaLavf',  h: { 'User-Agent': UA } },
    { n: 'uaBrow',  h: { 'User-Agent': BROWSER_UA } }
  ];
  var rows = [], bodies = {};

  return Promise.all(cands.map(function (c) {
    return httpGet(url, c.h, 3500).then(function (r) {
      var body = String(r.content || '');
      var ok = (Number(r.code) === 200) && body.length > 0;
      if (ok) bodies[c.n] = body;
      var brief = (ok || !body) ? '' : errPageBrief(body);
      rows.push(c.n + '=' + (r.code === '' ? 'net' : r.code) + '/' + body.length + 'B' + (brief ? '[' + brief + ']' : ''));
      return ok ? c : null;
    });
  })).then(function (winners) {
    winners = candidatesPicked(winners);
    if (!winners.length) {
      var r0 = { header: cands[0].h, verdict: 'blocked', rows: rows, ts: now, ttl: PLAY_BLOCK_TTL };
      PLAY_PROBE_CACHE[host] = r0;
      return r0;
    }
    // m3u8 能开的候选，逐个并行取它的「第一个分片」
    var segs = [];
    for (var i = 0; i < winners.length; i++) {
      var seg = firstSegment(bodies[winners[i].n], url);
      if (seg) segs.push({ c: winners[i], seg: seg });
    }
    if (!segs.length) {          // 没有分片行（纯直播列表等）：按能开处理
      var r1 = { header: winners[0].h, verdict: 'ok', rows: rows, ts: now, ttl: PLAY_PROBE_TTL };
      PLAY_PROBE_CACHE[host] = r1;
      return r1;
    }
    return Promise.all(segs.map(function (x) {
      return httpGet(x.seg, x.c.h, 3500).then(function (r) {
        var body = String(r.content || '');
        var ok = (Number(r.code) === 200) && body.length >= 64;   // 首片至少几十字节
        rows.push(x.c.n + ':片=' + (r.code === '' ? 'net' : r.code) + '/' + body.length + 'B');
        return ok ? x : null;
      });
    })).then(function (segWins) {
      segWins = candidatesPicked(segWins);
      var res = segWins.length
        ? { header: segWins[0].c.h, verdict: 'ok', rows: rows, ts: now, ttl: PLAY_PROBE_TTL }
        : { header: winners[0].h, verdict: 'seg-bad', rows: rows, ts: now, ttl: PLAY_PROBE_TTL };
      PLAY_PROBE_CACHE[host] = res;
      return res;
    });
  });
}

/* v2.6.1：换 URL 形态再试。
 * CDN 的访问控制按访问路径族配置：原参数那族（decry/…/hls/decrypt/index.m3u8）被拦时，
 * 20211122/uploading/… 或降清晰度那族可能不受同一规则管。这里并行取几族地址，
 * 每族用 spec 头探一次 m3u8；哪族通了就用哪族，并继续走「首分片」那一级校验。 */
function probeAltUrls(baseParams) {
  var list = [];
  for (var i = 0; i < ALT_VARIANTS.length; i++) {
    (function (v) {
      var p = {};
      for (var k in baseParams) p[k] = baseParams[k];
      if (v.dt) p.domain_type = v.dt; else delete p.domain_type;
      if (v.rs) p.resolution = v.rs; else delete p.resolution;
      list.push(
        apiRequest('/App/Resource/VurlDetail/showOne', p).then(function (r) {
          return (r && r.ok && r.data && r.data.url) ? { url: r.data.url, tag: v.tag } : null;
        }).catch(function () { return null; })
      );
    })(ALT_VARIANTS[i]);
  }
  return Promise.all(list).then(function (rs) {
    var urls = [];
    for (var i = 0; i < rs.length; i++) if (rs[i]) urls.push(rs[i]);
    if (!urls.length) return null;
    var h = { 'User-Agent': UA, 'Referer': SPEC_REFERER };
    var altRows = [urls.length + '族=并行探测'];
    return Promise.all(urls.map(function (u) {
      return httpGet(u.url, h, 3500).then(function (r) {
        var body = String(r.content || '');
        var ok = (Number(r.code) === 200) && body.length > 0;
        if (!ok) {
          var brief = errPageBrief(body);
          altRows.push(u.tag + '=' + (r.code === '' ? 'net' : r.code) + '/' + body.length + 'B' + (brief ? '[' + brief + ']' : ''));
        }
        return ok ? { u: u, body: body } : null;
      });
    })).then(function (hits) {
      var hit = null;
      for (var i = 0; i < hits.length; i++) if (hits[i]) { hit = hits[i]; break; }
      if (!hit) return { url: '', header: h, verdict: 'blocked', tag: 'alt', rows: altRows };
      // 通了的族还要再验首分片（技能契约第 3 层）
      var seg = firstSegment(hit.body, hit.u.url);
      if (!seg) return { url: hit.u.url, tag: hit.u.tag, header: h, verdict: 'ok', rows: [hit.u.tag + '=m3u8通'] };
      return httpGet(seg, h, 6000).then(function (r) {
        var body = String(r.content || '');
        var ok = (Number(r.code) === 200) && body.length >= 64;
        return {
          url: hit.u.url, tag: hit.u.tag, header: h,
          verdict: ok ? 'ok' : 'seg-bad',
          rows: [hit.u.tag + '=m3u8通/片=' + (r.code === '' ? 'net' : r.code) + '/' + body.length + 'B']
        };
      });
    });
  });
}
function candidatesPicked(arr) {
  var out = [];
  for (var i = 0; i < arr.length; i++) if (arr[i]) out.push(arr[i]);
  return out;
}

/* ===================== v2.8.0：播放器「请求形态」探测（在手机本地做） =====================
 *
 * 事实：同一个手机、同一网络、同一 CDN 地址 —— TVBox(py 版) 能播、这个 App 不能播。
 * ⇒ CDN 那条「access control」规则**不是纯 IP 规则**，而是按**请求形态**放行。
 *   形态 = 协议版本(http1.1/h2) + TLS 指纹 + 请求头组合 + 连的是哪个边缘节点。
 *
 * 关键：cat 源就跑在这个 App 里，它发请求用的是**和播放器同一个 OkHttp 栈**
 *      (App 的 OkHttp.player() / OkHttp.client() 同源，见 /home/easytv catvod/net/OkHttp.java)。
 *      所以源可以在手机上把「播放器也能原样复现」的几种形态各试一遍，谁通就用谁：
 *      把对应的 URL + 播放头交给播放器，播放器就会复现出那个能过的形态。
 *
 * 播放器能复现的形态（源都能构造）：
 *   URL ： https://host/…            （和 py 版一样）
 *         http://host/…             （明文 ⇒ OkHttp 走 HTTP/1.1、无 TLS 指纹，
 *                                    日志里 App 播放器是 protocol=h2）
 *         https://<边缘IP>/… + Host: host   （换边缘节点；本域名有 2 个 A 记录）
 *   头  ： {UA,Referer}(py 版原样) / 只 UA / 无头
 *         （TVBox 侧有可能压根没把 header 带上——py 版把 header 存成 JSON 字符串，
 *          不同 TVBox 分支解析能力不同，丢了头反而可能过）
 *
 * ⚠️ 探测请求必须**照抄播放器的形态**：带 Range: bytes=0-1048575
 *    （media3 取 HLS 播放列表就是这么发的，见 App 日志 MultivariantPlaylist 那行）。
 *    否则会出现「源探测通了、播放器还是被拦」。
 *
 * ⚠️ 探测**必须缓存**：App 取流失败会连着重试好几轮（withRetry 3 次 + 播放器重取流），
 *    每轮都打一遍 CDN 反而会把这一轮的请求也搭进去 —— v2.6.x 就是这么把自己作死的。
 *    成功的形态缓存 10 分钟；全失败也缓存 60 秒，避免重试风暴打爆 CDN。
 */
var CDN_IPS = {
  'vd.wmvbo.com': ['180.130.97.159', '112.192.17.189']
};
var SHAPE_CACHE = {};        // host -> {ts, pick:{url, header, tag}}  pick=null 表示这一轮全挂
var SHAPE_TTL_OK  = 10 * 60 * 1000;
var SHAPE_TTL_BAD = 60 * 1000;
var SHAPE_TIMEOUT = 3500;

function pyHeader(extra) {
  var h = { 'User-Agent': 'Lavf/57.83.100', 'Referer': 'http://WJiZxLXA2.com/' };
  if (extra) for (var k in extra) h[k] = extra[k];
  return h;
}
function splitUrl(u) {
  var m = /^https?:\/\/([^\/?#]+)(\/[^?#]*)?(\?[^#]*)?/i.exec(String(u || ''));
  if (!m) return null;
  return { host: m[1], path: m[2] || '/', query: m[3] || '' };
}
function rebuild(u, scheme, host) {
  var p = splitUrl(u);
  if (!p) return u;
  return scheme + '://' + host + p.path + p.query;
}
function headerVariants() {
  return [
    { tag: 'py',    h: pyHeader() },
    { tag: 'ua',    h: { 'User-Agent': 'Lavf/57.83.100' } },
    { tag: 'none',  h: {} }
  ];
}
function shapeCandidates(url) {
  var p = splitUrl(url);
  if (!p) return [];
  var out = [];
  var hv = headerVariants();
  var ips = CDN_IPS[p.host] || [];
  // 第一轮：最可能的四种（https+py / https+无头 / http+py / https+换IP+py）
  out.push({ tag: 'https+py',   url: rebuild(url, 'https', p.host), h: hv[0].h });
  out.push({ tag: 'https+none', url: rebuild(url, 'https', p.host), h: hv[2].h });
  out.push({ tag: 'http+py',    url: rebuild(url, 'http',  p.host), h: hv[0].h });
  if (ips.length) out.push({ tag: 'https+ip+' + ips[0], url: rebuild(url, 'https', ips[0]), h: pyHeader({ 'Host': p.host }) });
  // 第二轮：备选
  out.push({ tag: 'https+ua',   url: rebuild(url, 'https', p.host), h: hv[1].h });
  out.push({ tag: 'http+none',  url: rebuild(url, 'http',  p.host), h: hv[2].h });
  for (var i = 0; i < ips.length; i++) {
    out.push({ tag: 'http+ip+' + ips[i], url: rebuild(url, 'http', ips[i]), h: pyHeader({ 'Host': p.host }) });
  }
  return out;
}
function probeShape(cand) {
  // 照抄播放器：带 Range、Accept-Encoding 默认；判 200/206 且 body 是 m3u8
  var h = {};
  for (var k in cand.h) h[k] = cand.h[k];
  h['Range'] = 'bytes=0-1048575';
  return httpGet(cand.url, h, SHAPE_TIMEOUT).then(function (r) {
    var body = String(r.content || '');
    var code = Number(r.code);
    var ok = (code === 200 || code === 206) && body.indexOf('#EXTM3U') >= 0;
    return { tag: cand.tag, url: cand.url, h: cand.h, ok: ok, code: r.code, len: body.length };
  }).catch(function () {
    return { tag: cand.tag, url: cand.url, h: cand.h, ok: false, code: 'err', len: 0 };
  });
}
function probeShapesRound(cands) {
  // 一轮并行；谁先通用谁（不等其它）
  return Promise.all(cands.map(probeShape)).then(function (rows) {
    for (var i = 0; i < rows.length; i++) if (rows[i].ok) return rows[i];
    return null;
  });
}
function resolveShape(url) {
  var p = splitUrl(url);
  if (!p) return Promise.resolve(null);
  var c = SHAPE_CACHE[p.host];
  var now = Date.now();
  if (c && (now - c.ts) < (c.pick ? SHAPE_TTL_OK : SHAPE_TTL_BAD)) {
    return Promise.resolve(c.pick || null);
  }
  var all = shapeCandidates(url);
  var round1 = all.slice(0, 4);
  var round2 = all.slice(4);
  return probeShapesRound(round1).then(function (hit) {
    if (hit) {
      SHAPE_CACHE[p.host] = { ts: Date.now(), pick: hit };
      return hit;
    }
    if (!round2.length) { SHAPE_CACHE[p.host] = { ts: Date.now(), pick: null }; return null; }
    return probeShapesRound(round2).then(function (hit2) {
      SHAPE_CACHE[p.host] = { ts: Date.now(), pick: hit2 || null };
      return hit2 || null;
    });
  }).catch(function () { return null; });
}

async function play(flag, id, vipFlags) {
  /* v2.7.0：**播放路径 1:1 移植 py 版**（/home/spider/py/瓜子.py playerContent）。
   *
   * py 版做的事，只有这四件：
   *   1) id = "param||清晰度列表"，拆出 param；把最高清晰度写进 params['resolution']
   *   2) POST /App/Resource/VurlDetail/showOne
   *   3) 原样返回 data['url']
   *   4) header = {"User-Agent":"Lavf/57.83.100","Referer":"http://WJiZxLXA2.com/"}
   *
   * v2.6.x 我在这条链上多做了三件事，**每一件都会让 App 播不出来**：
   *   a) 拿 4~7 组候选头 + 备用线路去反复请求 CDN 做「可达性探测」——
   *      同一个 IP 在几秒内连打 CDN 十几次，WAF 会把**播放器随后那一次请求**也一起拦掉
   *      （py 版是 0 次 CDN 请求，播放器那一次是第一次也是唯一一次）。
   *   b) format 给了 'application/vnd.apple.mpegurl'：media3 的 MimeTypes 只认
   *      'application/x-mpegURL'，这个值不在 HLS 识别表里，media3 会直接判
   *      「容器不支持」(ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED=3003)。
   *   c) 探测不通过时返回空 url：播放器一次都不去请求 m3u8。
   *
   * 现在：play() 对 CDN **零请求**，只做一次 showOne，然后把地址原样交给播放器。 */
  return withBudget(async function () {
    if (!id) return JSON.stringify({ parse: 0, playUrl: '', url: '', header: {}, msg: '瓜子：缺少播放参数' });
    var params = {};
    try {
      String(id).split('&').forEach(function (kv) {
        var i = kv.indexOf('=');
        if (i > 0) params[kv.slice(0, i)] = kv.slice(i + 1);
      });
    } catch (e) {}
    // py 版：id = param||res1@res2，清晰度取最高写回 params.resolution
    try {
      var seg = String(id).split('||');
      if (seg.length > 1) {
        var rs = seg[1].split('@').filter(function (x) { return x !== ''; });
        if (rs.length) {
          rs.sort(function (a, b) {
            var na = parseInt(a, 10), nb = parseInt(b, 10);
            var oa = isNaN(na) ? 0 : na, ob = isNaN(nb) ? 0 : nb;
            return ob - oa;
          });
          params.resolution = rs[0];
        }
      }
    } catch (e) {}
    if (!params.vod_d_id || !params.vurl_id) {
      return JSON.stringify({ parse: 0, playUrl: '', url: '', header: {}, msg: '瓜子：播放参数不完整 [' + BUILD + ']' });
    }

    var r = await apiRequest('/App/Resource/VurlDetail/showOne', params);
    if (!r || !r.ok || !r.data || !r.data.url) {
      return JSON.stringify({
        parse: 0, playUrl: '', url: '', header: {},
        msg: '瓜子：取不到播放地址' + (r && r.msg ? '(' + r.msg + ')' : '') + ' [' + BUILD + ']'
      });
    }
    var url = r.data.url;

    // 会员校验：py 版不判，App 版保留（只拦「明确不可播」的 VIP 未购）
    var state = r.data.state || '';
    var payPlayable = r.data.pay_playable || '0';
    if (state === 'VIP' && String(payPlayable) !== '1') {
      return JSON.stringify({ parse: 0, playUrl: '', url: '', header: {}, msg: '瓜子：该资源需要会员 [' + BUILD + ']' });
    }

    /* v2.8.0：在手机本地试几种「播放器也能复现」的请求形态（见上面 resolveShape 的说明），
     * 谁通用谁 —— 把那个形态的 URL + 播放头交给播放器，播放器就会原样复现它。
     * 探不通就退回 py 版原样（https + py 头）。探测结果按域名缓存，不会每轮重试都打 CDN。 */
    var shape = null;
    try { shape = await resolveShape(url); } catch (e) { shape = null; }
    var outUrl = url;
    var header = pyHeader();
    if (shape && shape.ok) {
      outUrl = shape.url;
      header = shape.h;
      PROBE_NOTE = '形态=' + shape.tag;
    } else {
      PROBE_NOTE = '形态=py默认(本机试了多种形态都没通)';
    }

    var res = JSON.stringify({
      parse: 0,
      playUrl: '',
      url: outUrl,
      header: header,
      format: PLAY_FMT,
      // App 会把 play 返回的原始 JSON 原样打进日志（SiteApi: SpiderDebug.log("player", playerContent)），
      // 未知字段不影响 Result 解析。这里把形态探测结论带出去，日志里一眼能看出播放器拿到的是什么。
      note: '瓜子v2.8.0 ' + PROBE_NOTE + ' host=' + (splitUrl(outUrl) || {}).host
    });
    PLAY_URL_CACHE[params.vod_d_id + '|' + params.vurl_id + '|' + (params.resolution || '')] = { res: res, ts: Date.now() };
    return res;
  }, '播放');
}

export function __jsEvalReturn() {
  return { init, home, homeVod, category, detail, play, search,
           __shapeCandidates: shapeCandidates, __resolveShape: resolveShape,
           __probeShape: probeShape, __splitUrl: splitUrl };
}
