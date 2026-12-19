// 域名与 URL 安全校验：防 SSRF、防端口探测、防内网穿透

const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const BLOCKED_SUFFIXES = ['.local', '.internal', '.localhost', '.home.arpa', '.test'];

/**
 * 接受裸域名、http(s) 协议、协议相对 URL（//example.com）及带路径/查询的输入，
 * 统一返回裸域名；非法返回 null。协议一律过滤，不影响结果。
 */
export function normalizeDomain(input: string | null | undefined): string | null {
  if (!input) return null;
  let d = input.trim().toLowerCase();
  if (!d || d.length > 253) return null;

  // 协议相对 URL（//example.com）按 https 处理，再统一去协议
  d = d.replace(/^\/\//, 'https://');
  d = d.replace(/^[a-z][a-z0-9+.-]*:\/\//, ''); // 去协议（http/https/其它一律剥离）
  d = d.split(/[/?#]/)[0]; // 去路径 / 查询 / 片段
  if (!d || d.includes('@') || d.includes(':')) return null; // 禁 userinfo / 端口 / IPv6
  if (d.endsWith('.')) d = d.slice(0, -1);
  if (!DOMAIN_RE.test(d)) return null;
  return d;
}

/** 所有 IP 字面量一律拒绝，避免 DNS rebinding 与内网探测 */
function isIpLiteral(host: string): boolean {
  if (IPV4_RE.test(host)) return true;
  if (host.includes(':')) return true; // IPv6
  return false;
}

/** 图标/API 目标 URL 白名单校验 */
export function isPublicHttpUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  if (u.port && u.port !== '80' && u.port !== '443') return false;

  const host = u.hostname.toLowerCase();
  if (isIpLiteral(host)) return false;
  if (host === 'localhost' || BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) return false;
  return true;
}

/** 手动跟随重定向，每一跳重新校验，最多 maxRedirects 次 */
export async function safeFetch(
  url: string,
  init: RequestInit = {},
  maxRedirects = 3,
): Promise<Response> {
  let current = url;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (!isPublicHttpUrl(current)) throw new Error('BLOCKED_URL');
    const res = await fetch(current, { ...init, redirect: 'manual' });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) return res;
      current = new URL(location, current).toString();
      continue;
    }
    return res;
  }
  throw new Error('TOO_MANY_REDIRECTS');
}
