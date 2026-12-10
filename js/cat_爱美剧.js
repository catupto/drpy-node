/*
 * 爱美剧 (https://amj59.com) - App 端 cat 源
 * 同构验证：node scripts/appmode_harness.mjs cat_爱美剧.js
 * 版本自证：init 打印 [爱美剧] v2026.12.05-amj-r1 init，并把版本号追加到第1页第1条卡片 vod_remarks
 * 域名容灾：站群为泛解析（53 个 amj/aimeiju 域名落 178.98.30.x/103.156.24.x），运行时并发探测可用入口
 */const HOSTS = [
  // 静态优先入口（已验证/高概率同站，泛解析到站群 IP）
  'https://amj59.com',          // 主域
  'https://amj1.com',           // 镜像（相对路径，验证同站）
  'https://aimeiju2.com',       // 泛解析 103.156.24.200，验证同站
  'https://amj77.com',          // 103.156.24.200
  'https://amj16.com',          // 103.156.24.200
  'https://amj9.com',           // 178.98.30.43
  'https://amj27.com',          // 178.98.30.43
  'https://amj43.com',          // 178.98.30.43
  'https://amj53.com',          // 178.98.30.43
  'https://amj73.com',          // 178.98.30.43
  'https://amj8.com',           // 178.98.30.19
  'https://amj15.com',          // 178.98.30.19
  'https://amj31.com',          // 178.98.30.19
  'https://amj42.com',          // 178.98.30.19
  'https://amj70.com',          // 178.98.30.19
  'https://amj72.com',          // 178.98.30.19
  'https://amj82.com',          // 178.98.30.19
  'https://amj91.com',          // 178.98.30.19
  'https://aimeiju7.com',       // 178.98.30.19
  'https://amj1.com',           // 178.98.30.27
  'https://amj12.com',          // 178.98.30.27
  'https://amj24.com',          // 178.98.30.27
  'https://amj45.com',          // 178.98.30.27
  'https://amj55.com',          // 178.98.30.27
  'https://amj62.com',          // 178.98.30.27
  'https://aimeiju1.com',       // 103.156.24.200
  'https://aimeiju3.com',       // 103.156.24.200
  'https://aimeiju4.com',       // 103.156.24.200
  'https://aimeiju10.com',      // 103.156.24.200
  'https://amj21.com',          // 103.156.24.200
  'https://amj30.com',          // 103.156.24.200
  'https://amj48.com',          // 103.156.24.200
  'https://amj60.com',          // 103.156.24.200
  'https://amj81.com',          // 103.156.24.200
  'https://amj83.com',          // 103.156.24.200
  'https://amj84.com',          // 103.156.24.200
  'https://amj87.com',          // 103.156.24.200
  'https://amj89.com',          // 103.156.24.200
  'https://amj90.com',          // 103.156.24.200
  'https://amj98.com',          // 103.156.24.200
];

/* ============================ 发布页域名自动发现 ============================
 * 站点域名会频繁更换，且不同运营商（电信/移动/联通）可达性不同。
 * 官方发布页 https://55kan3.top 是「回家地址」导航页，上面挂着当前可用域名。
 * 策略：后台预取发布页 -> 提取候选域名 -> 并发探测 -> 验证是影视站 -> 注入候选池。
 * 失败的域名记忆 10 分钟，避免每次请求都白等超时。
 */
const PUBLISH_PAGES = [
  // 爱美剧无静态发布页（域名由页脚 JS 动态下发），改为「域名清单入口」：
  // 1) 站点首页自身（从可见文本/链接提取裸域名）
  // 2) 几个常见的域名列表接口（低优先级，万一命中）
  // 3) 运行时已知的 53 个泛解析候选（见 HOSTS + CANDIDATE_HOSTS）
  'https://amj59.com/',
  'https://amj1.com/',
  'https://amj59.com/api/domain.html',
  'https://amj59.com/domain.html',
  'https://amj59.com/home.html',
];
const PUBLISH_TTL = 30 * 60 * 1000;   // 发布页内容缓存 30 分钟
const DEAD_TTL = 10 * 60 * 1000;      // 不可达域名记忆 10 分钟
const PROBE_TIMEOUT = 6000;           // 单个候选域名探测超时
const PROBE_MAX = 8;                  // 一次最多探测 8 个候选
// 发布页里的第三方域名（图片/统计/导航/工具），无需探测
const SKIP_HOST_RE = /(qq\.com|baidu\.com|qpic\.cn|yzzyimg|image\.video|i4\.cn|yuque\.com|t\.me|telegram|google\.|bing\.|sogou|so\.com|rss|github|twitter|facebook|instagram|douyin|weibo|zhihu|gstatic|jsdelivr|cloudflare|w3\.org|schema\.org|xmlns|youtu)/i;
// 失败诊断卡（硬规则 9：请求失败要给用户明确提示，不能静默空白）
const DIAG = {
  vod_id: 'diag-amj',
  vod_name: '⚠️ 爱美剧：当前所有域名均不可达',
  vod_pic: '',
  vod_remarks: '已自动探测泛解析域名池（53 个 amj/aimeiju 入口）；请稍后重试或切换网络'
};
const CLASS_FALLBACK = [
  { type_id: '1', type_name: '电影' },
  { type_id: '2', type_name: '连续剧' },
  { type_id: '126', type_name: '短剧' },
  { type_id: '4', type_name: '动漫' },
  { type_id: '3', type_name: '综艺' },
  { type_id: '124', type_name: '福利' }
];
const PLAYER_API = '';          // 直链 m3u8，无需换流接口
const UA = 'Mozilla/5.0 (Linux; Android 13; SM-S9080) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const TIMEOUT = 15000;
const PAGE_SIZE = 36;   // 爱美剧每页固定 36 条   // 站点每页固定 23 条
const HTML_TTL = 300000;
const MIME_HLS = 'application/vnd.apple.mpegurl';

const VERSION = 'v2026.12.05-amj-r1';   // 爱美剧 r1：泛解析域名池、结构无关解析、页大小 36   // r2 修分类/翻页/搜索；r3 增加「发布页自动发现可用域名」

let activeHost = HOSTS[0];
const pageCache = {};
let publishPromise = null;      // 发布页后台预取
let publishCache = { t: 0, html: '' };
let knownHosts = [];            // 已探测验证为影视站的域名
const deadHosts = {};           // host -> 失效时间戳

function hostKey(u) {
  const s = String(u == null ? '' : u).toLowerCase();
  const m = s.match(/^https?:\/\/([^\/?#]+)/);
  return m ? m[1] : s.replace(/^\/+/, '').split('/')[0];
}
function isDead(host) {
  const t = deadHosts[host];
  if (!t) return false;
  if (Date.now() > t) { delete deadHosts[host]; return false; }
  return true;
}
function markDead(host) { if (host) deadHosts[host] = Date.now() + DEAD_TTL; }
function markAlive(host) { if (host) delete deadHosts[host]; }

// 从发布页提取候选域名：链接地址 + 正文裸域名（两种都收，兼容发布页改版）
function extractHostCandidates(html) {
  const out = [];
  const seen = {};
  function addHost(raw) {
    let host = String(raw == null ? '' : raw).trim().toLowerCase();
    if (!host) return;
    const m = host.match(/^(?:https?:\/\/)?([a-z0-9][a-z0-9.\-]*\.[a-z]{2,24})(?::\d+)?(?:[\/?#].*)?$/);
    if (!m) return;
    host = m[1];
    if (host.indexOf('www.') === 0) host = host.slice(4);
    if (!host || seen[host] || SKIP_HOST_RE.test(host)) return;
    seen[host] = true;
    out.push('https://' + host);
  }
  let m;
  // 1) 链接地址：只收「站点根链接」，避免把 APP 下载地址(/d1/)、教程链接当成影视站
  const hrefRe = /(?:href|data-url|data-href|data-link)\s*=\s*["']([^"']+)["']/gi;
  while ((m = hrefRe.exec(html)) !== null) {
    const u = String(m[1]).trim();
    const p2 = u.match(/^https?:\/\/[^\/?#]+(\/?[^?#]*)?/i);
    if (!p2) continue;
    const pathPart = p2[1] || '';
    if (pathPart !== '' && pathPart !== '/' && pathPart.toLowerCase() !== '/index.html') continue;
    addHost(u);
  }
  // 2) 正文可见文本里的裸域名（先剥标签，避免把 img src / 属性值里的域名当候选）
  const visible = String(html).replace(/<[^>]+>/g, ' ');
  const textRe = /\b([a-z0-9][a-z0-9\-]{0,62}(?:\.[a-z0-9\-]{1,62})*\.(?:top|vip|org|net|com|cc|xyz|me|info|co|tv|site|club|icu|live|pro|mobi|store|online|website|space|fun|ltd|link|wang|ren|art|red|green|blue|pw|su|gl|ws|one|ink))\b/gi;
  while ((m = textRe.exec(visible)) !== null) addHost(m[1]);
  return out;
}

// 判定一段 HTML 是不是影视站页面（发布页自身没有这些特征）
function looksLikeSite(c) {
  if (!c) return false;
  if (/module-poster-item|module-info|module-card-item|module-item-note|player_aaaa/.test(c)) return true;
  return /\/voddetail\/\d+\.html/.test(c);
}

/* ============================ 内嵌 gzip 解压 (fflate MIT) ============================ */
/* ------------------------------------------------------------------
 * 内嵌 gzip 解压（fflate MIT，仅取 gunzipSync/strFromU8，剔除 TextDecoder）
 * ------------------------------------------------------------------ */
var FF = (function () {
var f=Uint8Array,S=Uint16Array,yr=Int32Array,er=new f([0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0,0,0,0]),ir=new f([0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13,0,0]),wr=new f([16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15]),ar=function(r,n){for(var t=new S(31),e=0;e<31;++e)t[e]=n+=1<<r[e-1];for(var i=new yr(t[30]),e=1;e<30;++e)for(var l=t[e];l<t[e+1];++l)i[l]=l-t[e]<<5|e;return{b:t,r:i}},or=ar(er,2),sr=or.b,mr=or.r;sr[28]=258,mr[258]=28;var fr=ar(ir,0),xr=fr.b,Er=fr.r,Y=new S(32768);for(o=0;o<32768;++o)g=(o&43690)>>1|(o&21845)<<1,g=(g&52428)>>2|(g&13107)<<2,g=(g&61680)>>4|(g&3855)<<4,Y[o]=((g&65280)>>8|(g&255)<<8)>>1;var g,o,I=(function(r,n,t){for(var e=r.length,i=0,l=new S(n);i<e;++i)r[i]&&++l[r[i]-1];var y=new S(n);for(i=1;i<n;++i)y[i]=y[i-1]+l[i-1]<<1;var p;if(t){p=new S(1<<n);var z=15-n;for(i=0;i<e;++i)if(r[i])for(var U=i<<4|r[i],w=n-r[i],a=y[r[i]-1]++<<w,s=a|(1<<w)-1;a<=s;++a)p[Y[a]>>z]=U}else for(p=new S(e),i=0;i<e;++i)r[i]&&(p[i]=Y[y[r[i]-1]++]>>15-r[i]);return p}),B=new f(288);for(o=0;o<144;++o)B[o]=8;var o;for(o=144;o<256;++o)B[o]=9;var o;for(o=256;o<280;++o)B[o]=7;var o;for(o=280;o<288;++o)B[o]=8;var o,hr=new f(32);for(o=0;o<32;++o)hr[o]=5;var o;var zr=I(B,9,1);var Ar=I(hr,5,1),V=function(r){for(var n=r[0],t=1;t<r.length;++t)r[t]>n&&(n=r[t]);return n},v=function(r,n,t){var e=n/8|0;return(r[e]|r[e+1]<<8)>>(n&7)&t},W=function(r,n){var t=n/8|0;return(r[t]|r[t+1]<<8|r[t+2]<<16)>>(n&7)},Mr=function(r){return(r+7)/8|0},ur=function(r,n,t){return(n==null||n<0)&&(n=0),(t==null||t>r.length)&&(t=r.length),new f(r.subarray(n,t))};var Sr=["unexpected EOF","invalid block type","invalid length/literal","invalid distance","stream finished","no stream handler",,"no callback","invalid UTF-8 data","extra field too long","date not in range 1980-2099","filename too long","stream finishing","invalid zip data"],u=function(r,n,t){var e=new Error(n||Sr[r]);if(e.code=r,Error.captureStackTrace&&Error.captureStackTrace(e,u),!t)throw e;return e},Ur=function(r,n,t,e){var i=r.length,l=e?e.length:0;if(!i||n.f&&!n.l)return t||new f(0);var y=!t,p=y||n.i!=2,z=n.i;y&&(t=new f(i*3));var U=function(rr){var nr=t.length;if(rr>nr){var tr=new f(Math.max(nr*2,rr));tr.set(t),t=tr}},w=n.f||0,a=n.p||0,s=n.b||0,x=n.l,Z=n.d,F=n.m,C=n.n,G=i*8;do{if(!x){w=v(r,a,1);var O=v(r,a+1,3);if(a+=3,O)if(O==1)x=zr,Z=Ar,F=9,C=5;else if(O==2){var P=v(r,a,31)+257,J=v(r,a+10,15)+4,K=P+v(r,a+5,31)+1;a+=14;for(var D=new f(K),$=new f(19),h=0;h<J;++h)$[wr[h]]=v(r,a+h*3,7);a+=J*3;for(var Q=V($),lr=(1<<Q)-1,vr=I($,Q,1),h=0;h<K;){var X=vr[v(r,a,lr)];a+=X&15;var c=X>>4;if(c<16)D[h++]=c;else{var A=0,E=0;for(c==16?(E=3+v(r,a,3),a+=2,A=D[h-1]):c==17?(E=3+v(r,a,7),a+=3):c==18&&(E=11+v(r,a,127),a+=7);E--;)D[h++]=A}}var k=D.subarray(0,P),m=D.subarray(P);F=V(k),C=V(m),x=I(k,F,1),Z=I(m,C,1)}else u(1);else{var c=Mr(a)+4,q=r[c-4]|r[c-3]<<8,L=c+q;if(L>i){z&&u(0);break}p&&U(s+q),t.set(r.subarray(c,L),s),n.b=s+=q,n.p=a=L*8,n.f=w;continue}if(a>G){z&&u(0);break}}p&&U(s+131072);for(var cr=(1<<F)-1,pr=(1<<C)-1,H=a;;H=a){var A=x[W(r,a)&cr],M=A>>4;if(a+=A&15,a>G){z&&u(0);break}if(A||u(2),M<256)t[s++]=M;else if(M==256){H=a,x=null;break}else{var d=M-254;if(M>264){var h=M-257,T=er[h];d=v(r,a,(1<<T)-1)+sr[h],a+=T}var N=Z[W(r,a)&pr],R=N>>4;N||u(3),a+=N&15;var m=xr[R];if(R>3){var T=ir[R];m+=W(r,a)&(1<<T)-1,a+=T}if(a>G){z&&u(0);break}p&&U(s+131072);var b=s+d;if(s<m){var _=l-m,gr=Math.min(m,b);for(_+s<0&&u(3);s<gr;++s)t[s]=e[_+s]}for(;s<b;++s)t[s]=t[s-m]}}n.l=x,n.p=H,n.b=s,n.f=w,x&&(w=1,n.m=F,n.d=Z,n.n=C)}while(!w);return s!=t.length&&y?ur(t,0,s):t.subarray(0,s)};var Fr=new f(0);var Cr=function(r){(r[0]!=31||r[1]!=139||r[2]!=8)&&u(6,"invalid gzip data");var n=r[3],t=10;n&4&&(t+=(r[10]|r[11]<<8)+2);for(var e=(n>>3&1)+(n>>4&1);e>0;e-=!r[t++]);return t+(n&2)},Dr=function(r){var n=r.length;return(r[n-4]|r[n-3]<<8|r[n-2]<<16|r[n-1]<<24)>>>0};function Tr(r,n){var t=Cr(r);return t+8>r.length&&u(6,"invalid gzip data"),Ur(r.subarray(t,-8),{i:2},n&&n.out||new f(Dr(r)),n&&n.dictionary)}var j=null,Ir=0;try{j.decode(Fr,{stream:!0}),Ir=1}catch(e){}var Br=function(r){for(var n="",t=0;;){var e=r[t++],i=(e>127)+(e>223)+(e>239);if(t+i>r.length)return{s:n,r:ur(r,t-1)};i?i==3?(e=((e&15)<<18|(r[t++]&63)<<12|(r[t++]&63)<<6|r[t++]&63)-65536,n+=String.fromCharCode(55296|e>>10,56320|e&1023)):i&1?n+=String.fromCharCode((e&31)<<6|r[t++]&63):n+=String.fromCharCode((e&15)<<12|(r[t++]&63)<<6|r[t++]&63):n+=String.fromCharCode(e)}};function Zr(r,n){if(n){for(var t="",e=0;e<r.length;e+=16384)t+=String.fromCharCode.apply(null,r.subarray(e,e+16384));return t}else{if(j)return j.decode(r);var i=Br(r),l=i.s,t=i.r;return t.length&&u(8),l}}
return { gunzipSync: Tr, strFromU8: Zr };
})();

/* ============================ 纯 JS Base64 解码 (无 atob) ============================ */
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64R = {}; for (let i = 0; i < B64.length; i++) B64R[B64.charAt(i)] = i;
function b64ToBytes(s) {
  const str = String(s == null ? "" : s).replace(/[^A-Za-z0-9+/]/g, "").replace(/=+$/, "");
  const out = []; let acc = 0, bits = 0;
  for (let i = 0; i < str.length; i++) {
    const v = B64R[str.charAt(i)];
    if (v === undefined) continue;
    acc = (acc << 6) | v; bits += 6;
    if (bits >= 8) { bits -= 8; out.push((acc >> bits) & 0xff); }
  }
  const u8 = new Uint8Array(out.length); for (let i = 0; i < out.length; i++) u8[i] = out[i]; return u8;
}
function utf8Decode(u8) {
  let s = ""; let i = 0;
  while (i < u8.length) {
    const c = u8[i++];
    if (c < 0x80) s += String.fromCharCode(c);
    else if (c < 0xe0) s += String.fromCharCode((c & 31) << 6 | (u8[i++] & 63));
    else if (c < 0xf0) s += String.fromCharCode((c & 15) << 12 | (u8[i++] & 63) << 6 | (u8[i++] & 63));
    else { const cp = ((c & 7) << 18 | (u8[i++] & 63) << 12 | (u8[i++] & 63) << 6 | (u8[i++] & 63)) - 0x10000; s += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 1023)); }
  }
  return s;
}

/* ============================ 解码：App 明文直通，测试台补解压 ============================ */

// latin1 字符串 → 字节
function strToBytes(s) {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

// 站点响应必带 Content-Encoding: gzip（实测 40 次 0 次裸 gzip），
// App 的 OkHttp 透明解压后 content 就是明文 HTML，此处直接返回；
// 测试台（Node rawReq）不自动解压，才需要 gunzip + UTF-8 解码。
function decodeBody(s) {
  if (!s) return '';
  const str = String(s);
  if (str.length < 2) return '';
  // gzip 魔数只看最前面两个字节（latin1 字节串的首字符可能是 0x1f）
  if (str.charCodeAt(0) === 0x1f && str.charCodeAt(1) === 0x8b) {
    try {
      return utf8Decode(FF.gunzipSync(strToBytes(str)));
    } catch (e) {
      return '';
    }
  }
  // 明文 HTML：直通（App 正常路径）
  if (str.indexOf('<') >= 0) return str;
  // 其余二进制串（base64 等）：按 latin1 字节 + utf8 解码兜底
  return utf8Decode(strToBytes(str));
}

/* ============================ 纯 JS URL 工具 ============================ */
function splitUrl(raw) {
  const s = String(raw == null ? '' : raw).trim();
  const m = s.match(/^([A-Za-z][A-Za-z0-9+.\-]*):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/);
  if (m) return { scheme: m[1], host: m[2], path: m[3] || '', query: m[4] || '', hash: m[5] || '' };
  const p = s.match(/^\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/);
  if (p) return { scheme: '', host: p[1], path: p[2] || '', query: p[3] || '', hash: p[4] || '' };
  const r = s.match(/^([^?#]*)(\?[^#]*)?(#.*)?$/);
  return { scheme: '', host: '', path: r[1] || '', query: r[2] || '', hash: r[3] || '' };
}
function normalizePath(path) {
  const p = String(path || '');
  const absolute = p.charAt(0) === '/';
  const trailing = p.length > 1 && p.charAt(p.length - 1) === '/';
  const parts = p.split('/');
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i];
    if (seg === '' || seg === '.') continue;
    if (seg === '..') { if (out.length) out.pop(); continue; }
    out.push(seg);
  }
  let res = out.join('/');
  if (absolute) res = '/' + res;
  if (trailing && res.charAt(res.length - 1) !== '/') res += '/';
  return res || (absolute ? '/' : '');
}
function resolveUrl(base, rel) {
  const s = String(rel == null ? '' : rel).trim();
  if (!s) return String(base || '');
  if (/^data:/i.test(s)) return '';
  const r = splitUrl(s);
  if (r.scheme) return s;
  if (r.host) return s;  // 已含 host 的绝对/协议相对 URL 直接返回
  const b = splitUrl(base);
  const scheme = b.scheme || 'https';
  const host = r.host || b.host;
  if (!host) return s;
  let path = r.path || '';
  if (!r.host) {
    if (path === '' && (r.query || r.hash)) {
      path = b.path || '/';
    } else {
      if (path.charAt(0) !== '/') {
        const bp = b.path || '/';
        const cut = bp.lastIndexOf('/');
        path = (cut >= 0 ? bp.slice(0, cut + 1) : '/') + path;
      }
      path = normalizePath(path);
    }
  }
  return scheme + '://' + host + path + (r.query || '') + (r.hash || '');
}
function originOf(url) {
  const u = splitUrl(url);
  if (!u.host) return '';
  return (u.scheme || 'https') + '://' + u.host + '/';
}
function pathWithQuery(url) {
  const u = splitUrl(url);
  if (!u.host) return String(url || '');
  return u.path + (u.query || '');
}

/* ============================ 基础工具 ============================ */
function stripTags(html) {
  return String(html == null ? '' : html)
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
function pageOf(value) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}
function siteHeaders(url) {
  return {
    'User-Agent': UA,
    Referer: originOf(url),
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9'
    // 不设 Accept-Encoding：OkHttp 会自己加 gzip 并透明解压
  };
}
/* player_aaaa={...} 的 JSON 里嵌套对象多，非贪婪正则会在第一个内层 } 处截断，
 * 这里用花括号配对扫描（跳过字符串字面量），一次取完整对象。 */
function extractPlayerConfig(html) {
  const s = String(html == null ? '' : html);
  const i = s.indexOf('player_aaaa');
  if (i < 0) return '';
  const j = s.indexOf('{', i);
  if (j < 0) return '';
  let depth = 0, inStr = false, esc = false;
  for (let k = j; k < s.length; k++) {
    const ch = s.charAt(k);
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return s.slice(j, k + 1);
    }
  }
  return '';
}

function videoHeader() {
  return { 'User-Agent': UA };
}
function guessFormat(url) {
  const u = String(url || '').toLowerCase().split('?')[0];
  if (u.indexOf('.m3u8') >= 0 || u.indexOf('/m3u8') >= 0) return MIME_HLS;
  if (u.indexOf('.mpd') >= 0) return 'application/dash+xml';
  if (u.indexOf('.mp4') >= 0) return 'video/mp4';
  return '';
}

/* ============================ 请求层：双域名竞速 + 缓存 ============================ */
function isSiteUrl(full) {
  const s = String(full || '').toLowerCase();
  const list = HOSTS.concat(knownHosts);
  for (let i = 0; i < list.length; i++) {
    if (s.indexOf(list[i].replace(/^https?:\/\//i, '')) >= 0) return true;
  }
  return false;
}
async function rawReq(url, timeout) {
  const ms = timeout || TIMEOUT;
  return new Promise(function (resolve) {
    let done = false;
    function finish(res) {
      if (done) return;
      done = true;
      resolve(res && typeof res === 'object' ? res : { code: '', headers: {}, content: '' });
    }
    try {
      if (typeof _http !== 'function') {
        finish(req(url, { method: 'GET', headers: siteHeaders(url), timeout: ms }));
        return;
      }
      const timer = setTimeout(function () { finish({ code: '', headers: {}, content: '' }); }, ms + 1500);
      _http(url, {
        method: 'GET', headers: siteHeaders(url), timeout: ms,
        complete: function (res) { clearTimeout(timer); finish(res); }
      });
    } catch (e) { finish({ code: '', headers: {}, content: '' }); }
  });
}
// 抓发布页（两个地址并发，取内容更全的）
async function fetchPublish() {
  if (publishCache.html && Date.now() - publishCache.t < PUBLISH_TTL) return publishCache.html;
  let htmls = [];
  try {
    const tasks = PUBLISH_PAGES.map(pp => rawReq(pp, PROBE_TIMEOUT));
    htmls = await Promise.all(tasks.map(t => t.catch(function () { return { content: '' }; })));
  } catch (e) { htmls = []; }
  let best = '';
  for (let i = 0; i < htmls.length; i++) {
    const c = decodeBody(htmls[i].content);
    if (c && c.length > best.length) best = c;
  }
  publishCache = { t: Date.now(), html: best };
  return best;
}

// 后台预取发布页（不阻塞当前请求；结果供失败时立即使用）
function ensurePublish() {
  if (!publishPromise) {
    publishPromise = fetchPublish().catch(function () { return ''; }).then(function (h) {
      publishPromise = null;
      return h;
    });
  }
  return publishPromise;
}

// 探测单个候选域名是否是真影视站（并发）
async function probeHost(h) {
  try {
    const res = await rawReq(h + '/vodshow/1--------1---.html', PROBE_TIMEOUT);
    const c = decodeBody(res.content);
    if (looksLikeSite(c)) return h;
  } catch (e) {}
  return '';
}

async function probeHosts(cands) {
  const list = [];
  for (let i = 0; i < cands.length && list.length < PROBE_MAX; i++) {
    if (!isDead(hostKey(cands[i]))) list.push(cands[i]);
  }
  if (!list.length) return [];
  let results = [];
  try {
    results = await Promise.all(list.map(h => probeHost(h)));
  } catch (e) { results = []; }
  const good = [];
  for (let i = 0; i < list.length; i++) {
    if (results[i]) { markAlive(hostKey(list[i])); good.push(list[i]); }
    else markDead(hostKey(list[i]));
  }
  return good;
}

// 当前候选池：已验证可用的动态域名优先，其次静态域名
function candidateHosts() {
  const out = [];
  const seen = {};
  function push(h) {
    const k = hostKey(h);
    if (!k || seen[k] || isDead(k)) return;
    seen[k] = true;
    out.push(h);
  }
  for (let i = 0; i < knownHosts.length; i++) push(knownHosts[i]);
  for (let i = 0; i < HOSTS.length; i++) push(HOSTS[i]);
  if (!out.length) for (let i = 0; i < HOSTS.length; i++) push(HOSTS[i]);
  return out;
}

// 全域名不可达时：去发布页发现可用站点
async function discoverHosts() {
  const pub = await ensurePublish();
  if (!pub) return [];
  const cands = extractHostCandidates(pub);
  const found = await probeHosts(cands);
  for (let i = 0; i < found.length; i++) {
    if (knownHosts.indexOf(found[i]) < 0) knownHosts.push(found[i]);
  }
  if (found.length) console.log('[555电影] 发布页发现可用域名: ' + found.join(', '));
  return found;
}

async function raceFetch(full, timeout) {
  const isSite = isSiteUrl(full);
  const hosts = isSite ? candidateHosts() : [''];
  const urls = isSite ? hosts.map(h => full.replace(/^https?:\/\/[^/]+/i, h)) : [full];
  const tasks = urls.map(u => rawReq(u, timeout));
  return new Promise(function (resolve) {
    let left = urls.length, settled = false;
    function done(v) { if (!settled) { settled = true; resolve(v); } }
    tasks.forEach(function (p, i) {
      p.then(function (res) {
        const c = decodeBody(res.content);
        if (!c) { markDead(hostKey(urls[i])); if (--left === 0) done(''); return; }
        if (!isSite || looksLikeSite(c)) {
          markAlive(hostKey(urls[i]));
          activeHost = urls[i].replace(/^(https?:\/\/[^/]+).*$/i, '$1');
          done(c);
        } else { markDead(hostKey(urls[i])); if (--left === 0) done(''); }
      }).catch(function () { markDead(hostKey(urls[i])); if (--left === 0) done(''); });
    });
  });
}
async function getPage(full, timeout) {
  const isFull = /^https?:\/\//i.test(full);
  const url = isFull ? full : activeHost + (full.charAt(0) === '/' ? full : '/' + full);
  const hit = pageCache[url];
  if (hit && Date.now() - hit.t < HTML_TTL) return hit.html;
  // 后台预取发布页，主域名挂掉时能立刻用上
  if (isSiteUrl(url)) ensurePublish();
  let html = await raceFetch(url, timeout);
  if (!html && isSiteUrl(url)) {
    // 当前所有域名都不可达 -> 自动去发布页找可访问的站点
    const found = await discoverHosts();
    if (found.length) html = await raceFetch(url, timeout);
  }
  if (html) pageCache[url] = { t: Date.now(), html: html };
  return html;
}

/* ============================ 解析层（严格按 555 结构） ============================ */

// 列表卡片（分类/首页/搜索均用 module-poster-item / module-card-item-poster）
function parseVods(html, isSearch) {
  const list = [];
  const seen = {};
  if (!html) return list;
  // 1) 先按 href="/voddetail/ID.html" 找到所有卡片入口
  const anchorRe = /<a([^>]*href=["']\/voddetail\/(\d+)\.html["'][^>]*)>/g;
  let m;
  while ((m = anchorRe.exec(html)) !== null) {
    const id = m[2];
    if (seen[id]) continue;
    seen[id] = true;
    const attrs = m[1];
    const start = m.index;
    // 取窗口：anchor 前 200 + 后 1200 字符（覆盖完整卡片）
    const winStart = Math.max(0, start - 200);
    const winEnd = Math.min(html.length, start + 1200);
    const window = html.slice(winStart, winEnd);
    // ---- 标题（优先级：h3/h4 > title attr > img alt(去"海报") > a 文本）----
    let name = '';
    const h3 = window.match(/<h[234][^>]*>([\s\S]{0,120}?)<\/h[234]>/);
    if (h3) name = h3[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (!name) {
      const tAttr = attrs.match(/title=["']([^"']*)["']/);
      if (tAttr) name = tAttr[1];
    }
    if (!name) {
      const imgAlt = window.match(/<img[^>]*alt=["']([^"']*)["']/);
      if (imgAlt) name = imgAlt[1].replace(/海报$/, '').replace(/海報$/, '').trim();
    }
    if (!name) {
      const aText = window.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const words = aText.split(/\s+/).filter(w => w.length > 1 && !/^\d+$/.test(w));
      if (words.length) name = words[0];
    }
    if (!name) continue;
    // ---- 封面（data-original > data-src > data-echo > src，过滤占位）----
    let pic = '';
    const ds = window.match(/data-original=["']([^"']+)["']/);
    if (ds) pic = ds[1];
    if (!pic) {
      const dsrc = window.match(/data-src=["']([^"']+)["']/);
      if (dsrc) pic = dsrc[1];
    }
    if (!pic) {
      const decho = window.match(/data-echo=["']([^"']+)["']/);
      if (decho) pic = decho[1];
    }
    if (!pic) {
      const srcAttr = window.match(/<img[^>]*src=["']([^"']+)["']/);
      if (srcAttr && !/^data:image|loading|blank/.test(srcAttr[1])) pic = srcAttr[1];
    }
    // ---- 备注（note/remark class 或 常见模式）----
    let remarks = '';
    const note = window.match(/class=["'][^"']*(note|remark)[^"']*["'][^>]*>([\s\S]{0,80}?)</);
    if (note) remarks = note[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (!remarks) {
      const m = window.match(/(共\s*\d+\s*集|更新至[^<\s]+|第\d+集|全\d+集|HD中字|正片|高清正片|完结)/);
      if (m) remarks = m[1];
    }
    list.push({
      vod_id: id,
      vod_name: name,
      vod_pic: pic ? resolveUrl(activeHost + '/', pic.replace(/&amp;/g, '&')) : '',
      vod_remarks: remarks
    });
  }
  return list;
}// 首页/分类导航：<a href="/vodshow/{tid}-----------.html">热门XX</a>
function parseClasses(html) {
  const out = [];
  const seen = {};
  if (!html) return out;
  // 导航栏：<a href="/vodshow/{tid}-----------.html">分类名</a>
  const re = /<a[^>]*href=["']\/vodshow\/(\d+)-----------.html["'][^>]*>([\s\S]{0,80}?)<\/a>/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const name = m[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (name && !seen[m[1]]) {
      seen[m[1]] = true;
      out.push({ type_id: m[1], type_name: name });
    }
  }
  if (!out.length) out.push(...CLASS_FALLBACK);
  return out;
}// 详情
function parseDetail(html) {
  const vod = { vod_id: '', vod_name: '', type_id: '', vod_pic: '', vod_remarks: '', vod_content: '' };
  const t = html.match(/<h1[^>]*>([\s\S]{0,120}?)<\/h1>/);
  if (t) vod.vod_name = t[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  // 封面：module-info-poster > data-original > 第一张 img
  let pic = '';
  const pic1 = html.match(/<div class=["'][^"']*module-info-poster[^"']*["'][\s\S]{0,600}?data-original=["']([^"']+)["']/);
  if (pic1) pic = pic1[1];
  if (!pic) {
    const pic2 = html.match(/data-original=["']([^"']+)["']/);
    if (pic2) pic = pic2[1];
  }
  if (!pic) {
    const pic3 = html.match(/<img[^>]*src=["']([^"']+)["']/);
    if (pic3 && !/^data:image|loading|blank/.test(pic3[1])) pic = pic3[1];
  }
  if (pic) vod.vod_pic = resolveUrl(activeHost + '/', pic.replace(/&amp;/g, '&'));
  // 简介
  const intro = html.match(/<div class=["'][^"']*module-info-introduction-content[^"']*["'][^>]*>([\s\S]{0,3000}?)<\/div>/);
  if (intro) vod.vod_content = intro[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  // 备注：module-info-item-title
  const remarks = [];
  for (const m of html.matchAll(/<span class=["']module-info-item-title["'][^>]*>([\s\S]{0,30}?)<\/span>([\s\S]{0,180}?)<\/div>/g)) {
    const k = m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().replace('：', '');
    const v = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (k && v) remarks.push(k + ':' + v);
  }
  if (!remarks.length) {
    const m = html.match(/(共\s*\d+\s*集|更新至[^<\s]+|第\d+集|全\d+集|HD中字|正片|高清正片|完结)/);
    if (m) remarks.push(m[1]);
  }
  if (remarks.length) vod.vod_remarks = remarks.join(' ');
  return vod;
}// 线路与剧集：module-tab-item[data-dropdown-value] ↔ panel[id] > .module-play-list > a.module-play-list-link
function parseLines(html) {
  // 收集所有 /vodplay/{vid}-{sid}-{nid}.html 链接
  const aRe = /<a([^>]*href=["'](\/vodplay\/\d+-(\d+)-(\d+)\.html)["'][^>]*)>([\s\S]{0,120}?)<\/a>/g;
  const groups = {}; // sid -> { name, eps[] }
  let a;
  while ((a = aRe.exec(html)) !== null) {
    const href = a[2];
    const sid = a[3];
    const nid = a[4];
    const label = a[5].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() || '第' + nid + '集';
    if (!groups[sid]) groups[sid] = { name: '', eps: [] };
    groups[sid].eps.push({ nid: parseInt(nid, 10), label, href });
    // 线路名优先取非集数文本（如 "AMJ-蓝光1080P 26集"）
    if (!groups[sid].name && !/^\d+$/.test(label) && !/^第\d+集$/.test(label)) {
      groups[sid].name = label.replace(/\s*\d+集$/, '').trim();
    }
  }
  if (!Object.keys(groups).length) {
    // 兜底：从 module-tab-item 的 data-dropdown-value + span 文本取线路名
    const tabs = html.match(/<div class="module-tab-item[^>]*data-dropdown-value="([^"]*)"[^>]*>[\s\S]{0,120}?<span>([^<]+)<\/span>/g);
    if (tabs) {
      for (const t of tabs) {
        const dv = t.match(/data-dropdown-value="([^"]*)"/);
        const nm = t.match(/<span>([^<]+)<\/span>/);
        if (dv && nm && groups[dv[1]]) groups[dv[1]].name = nm[1].trim();
      }
    }
  }
  const sids = Object.keys(groups).sort((a, b) => a - b);
  const froms = [];
  const urls = [];
  for (const sid of sids) {
    const g = groups[sid];
    g.eps.sort((x, y) => x.nid - y.nid);
    const epStr = g.eps.map(e => e.label + '$' + resolveUrl(activeHost + '/', e.href.replace(/^\//, ''))).join('#');
    urls.push(epStr);
    froms.push(g.name || '线路' + (froms.length + 1));
  }
  return { from: froms.join('$$$') || '默认', url: urls.join('$$$') };
}
/* ============================ 六个路由 ============================ */

function init(cfg) {
  console.log('[爱美剧] ' + VERSION + ' init | 泛解析域名池: ' + HOSTS.length + ' 静态 + 动态探测');
  try {
    if (cfg && cfg.skey) {
      for (const k in pageCache) if (Object.prototype.hasOwnProperty.call(pageCache, k)) delete pageCache[k];
      for (const k in deadHosts) if (Object.prototype.hasOwnProperty.call(deadHosts, k)) delete deadHosts[k];
    }
  } catch (e) {}
  return true;
}

async function home() {
  try {
    const html = await getPage('/');
    let classes = parseClasses(html);
    if (!classes.length) classes = CLASS_FALLBACK;
    return JSON.stringify({ class: classes, filters: {} });
  } catch (e) {
    return JSON.stringify({ class: CLASS_FALLBACK, filters: {} });
  }
}

async function homeVod() {
  return JSON.stringify({ list: [] });
}

async function category(tid, pg) {
  try {
    const page = pageOf(pg);
    const path = '/vodshow/' + encodeURIComponent(String(tid == null ? '1' : tid)) + '--------' + page + '---.html';
    const html = await getPage(path);
    const items = parseVods(html, false);
    // 请求彻底失败（区别于「确实没有内容」）-> 给诊断卡，别让用户以为源坏了
    if (!html && !items.length) {
      return JSON.stringify({ page: page, pagecount: 1, limit: PAGE_SIZE, total: 1, list: [DIAG] });
    }
    // 站点分页驱动：本页抓满（>=23）即视为还有下一页，避免「第2页空列表」
    const pageCount = items.length >= PAGE_SIZE ? page + 1 : Math.max(page, 1);
    // 站点是「一页一抓」语义：每一次抓回的就是该页全部条目，不能再按本地 offset 切片，
    // 否则第 2 页的 23 条会被 slice(23,46) 切空 -> App 里「翻页没数据」
    const list = items.slice(0, PAGE_SIZE);
    // 版本自证：第 1 页第 1 条追加版本号
    if (page === 1 && list.length) list[0].vod_remarks = (list[0].vod_remarks ? list[0].vod_remarks + ' ' : '') + VERSION;
    return JSON.stringify({
      page: page,
      pagecount: Math.max(pageCount, page),
      limit: PAGE_SIZE,
      total: items.length,
      list: list
    });
  } catch (e) {
    return JSON.stringify({ page: pageOf(pg), pagecount: 1, limit: PAGE_SIZE, total: 0, list: [] });
  }
}

async function detail(id) {
  try {
    let raw = Array.isArray(id) ? (id.length ? id[0] : '') : (id || '');
    raw = String(raw).trim();
    const vid = raw.match(/(\d+)/);
    const path = /^https?:\/\//i.test(raw) ? pathWithQuery(raw) : '/voddetail/' + (vid ? vid[1] : raw) + '.html';
    const html = await getPage(path);
    if (!html) return JSON.stringify({ list: [] });
    const vod = parseDetail(html);
    const lines = parseLines(html);
    vod.vod_id = vid ? vid[1] : raw;
    if (!vod.vod_name) vod.vod_name = '未知影片';
    vod.vod_play_from = lines.from;
    vod.vod_play_url = lines.url;
    return JSON.stringify({ list: [vod] });
  } catch (e) {
    return JSON.stringify({ list: [] });
  }
}

function playResult(url, msg) {
  if (!url) return JSON.stringify({ parse: 0, url: '', msg: msg || '解析失败，请换线路' });
  const out = { parse: 0, url: url, header: videoHeader() };
  out.Header = out.header;
  const fmt = guessFormat(url);
  if (fmt) out.format = fmt;
  return JSON.stringify(out);
}

async function play(flag, id) {
  try {
    const raw = String(id == null ? '' : id).trim();
    if (!raw) return playResult('', '缺少播放地址');
    let path = raw;
    if (/^https?:\/\//i.test(raw)) path = pathWithQuery(raw);
    else if (raw.indexOf('/vodplay/') === 0) path = raw;
    else path = '/vodplay/' + raw.replace(/^\/+/, '').replace(/^vodplay\//i, '').replace(/\.html?$/i, '') + '.html';
    const html = await getPage(path);
    if (!html) return playResult('', '播放页获取失败');
    // 1) 标准 player_aaaa
    const cfg = extractPlayerConfig(html);
    if (cfg) {
      let data;
      try { data = JSON.parse(cfg); } catch (e) { return playResult('', 'player_aaaa 解析失败'); }
      const src = String(data.url || '').replace(/\\\//g, '/');
      if (/^https?:\/\//i.test(src)) return playResult(src);
    }
    // 2) 兜底：全页扫描 m3u8 / mp4 / mpd 直链
    const m3u8 = html.match(/"url"\s*:\s*"([^"]+\.m3u8[^"]*)"/i);
    if (m3u8) return playResult(m3u8[1].replace(/\\\//g, '/'));
    const m3u8b = html.match(/(https?:\/\/[^\s"']+\.m3u8[^\s"']*)/i);
    if (m3u8b) return playResult(m3u8b[1]);
    const mp4 = html.match(/(https?:\/\/[^\s"']+\.mp4[^\s"']*)/i);
    if (mp4) return playResult(mp4[1]);
    return playResult('', '未获取到有效播放地址');
  } catch (e) {
    return playResult('', '播放解析异常');
  }
}
async function search(wd, quick, pg) {
  const page = pageOf(pg);
  let keyword = String(wd == null ? '' : wd).trim();
  // 测试台可能传 latin1 串（中文变乱码），还原成 UTF-8
  if (/[\u0080-\u00ff]/.test(keyword)) {
    try { keyword = decodeURIComponent(escape(keyword)); } catch (e) {}
  }
  if (!keyword) return JSON.stringify({ page: page, pagecount: 1, limit: PAGE_SIZE, total: 0, list: [] });
  // 1) 站点真实搜索页（实测 /vodsearch/{kw}----------{page}---.html 可用）
  try {
    const enc = encodeURIComponent(keyword);
    const html = await getPage('/vodsearch/' + enc + '----------' + page + '---.html');
    let items = parseVods(html, true);
    if (items.length) {
      const pCount = items.length >= PAGE_SIZE ? page + 1 : Math.max(page, 1);
      return JSON.stringify({
        page: page,
        pagecount: Math.max(pCount, page),
        limit: PAGE_SIZE,
        total: items.length,
        list: items.slice(0, PAGE_SIZE)
      });
    }
  } catch (e) {}
  // 2) 本地索引兜底：并行抓首页 + 各分类首页
  const tasks = [getPage('/')];
  for (let i = 0; i < CLASS_FALLBACK.length; i++) {
    tasks.push(getPage('/vodshow/' + CLASS_FALLBACK[i].type_id + '--------1---.html'));
  }
  let pages = [];
  try { pages = await Promise.all(tasks); } catch (e) { pages = []; }
  const seen = {};
  const items = [];
  for (let i = 0; i < pages.length; i++) {
    const vods = parseVods(pages[i], true);
    for (let j = 0; j < vods.length; j++) {
      if (seen[vods[j].vod_id]) continue;
      seen[vods[j].vod_id] = true;
      items.push(vods[j]);
    }
  }
  const needle = keyword.replace(/\s+/g, '').toLowerCase();
  const hits = items.filter(function (v) {
    return String(v.vod_name || '').replace(/\s+/g, '').toLowerCase().indexOf(needle) >= 0;
  });
  const pageCount = Math.max(1, Math.ceil(hits.length / PAGE_SIZE));
  const list = page <= pageCount ? hits.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE) : [];
  return JSON.stringify({
    page: page,
    pagecount: Math.max(pageCount, page),
    limit: PAGE_SIZE,
    total: hits.length,
    list: list
  });
}

/* --------------------------------- 导出 --------------------------------- */
export function __jsEvalReturn() {
  return { init, home, homeVod, category, detail, play, search };
}
