import type { Env } from './types';

const CACHE_API = caches.default;

/**
 * 缓存键必须包含所有会改变响应体的参数变体，否则不同 format 的请求会互相读到对方的缓存。
 * 参与缓存的变体：domain / larger / size / format / b64 / throwOn404 / defaultAvatar。
 * nocache 只控制是否读写缓存，不进入键。
 */
export interface CacheVariant {
  larger: boolean;
  size: number;
  format: 'image' | 'json';
  b64: boolean;
  throwOn404: boolean;
  defaultAvatar: string | null;
}

export function cacheKey(domain: string, v: CacheVariant): Request {
  const params = new URLSearchParams();
  if (v.larger) params.set('larger', 'true');
  if (v.size && v.size !== 64) params.set('size', String(v.size));
  if (v.format === 'json') params.set('format', 'json');
  if (v.b64) params.set('b64', 'true');
  if (v.throwOn404) params.set('throw-error-on-404', 'true');
  if (v.defaultAvatar) params.set('default-avatar', v.defaultAvatar);
  const qs = params.toString();
  return new Request(`https://cf-favicon.internal/${domain}${qs ? '?' + qs : ''}`, { method: 'GET' });
}

export async function readCache(key: Request): Promise<Response | null> {
  try {
    return (await CACHE_API.match(key)) ?? null;
  } catch {
    return null;
  }
}

/** 入参须为 res.clone()，避免消耗响应体 */
export function writeCache(key: Request, res: Response, ttl: number, ctx: ExecutionContext): void {
  try {
    res.headers.set('Cache-Control', `public, max-age=${ttl}, stale-while-revalidate=86400`);
    ctx.waitUntil(CACHE_API.put(key, res));
  } catch {
    // 缓存写入失败不影响响应
  }
}

/** 可选 KV：缓存已发现的图标 URL 元数据，降级用 */
export async function readKv(env: Env, domain: string): Promise<string | null> {
  if (!env.FAVICON_CACHE) return null;
  try {
    return await env.FAVICON_CACHE.get(`icon:${domain}`);
  } catch {
    return null;
  }
}

export function writeKv(env: Env, domain: string, iconUrl: string, ctx: ExecutionContext): void {
  if (!env.FAVICON_CACHE) return;
  try {
    ctx.waitUntil(env.FAVICON_CACHE.put(`icon:${domain}`, iconUrl, { expirationTtl: 604800 }));
  } catch {
    // 忽略
  }
}

export function ttlSuccess(env: Env): number {
  return Number.parseInt(env.CACHE_TTL_SUCCESS ?? '', 10) || 604800;
}

export function ttlPlaceholder(env: Env): number {
  return Number.parseInt(env.CACHE_TTL_PLACEHOLDER ?? '', 10) || 3600;
}
