import type { Env } from './types';

const CACHE_API = caches.default;

/** 缓存键按域名 + 尺寸变体区分，不含 fallback 参数（fallback 只影响失败分支） */
export function cacheKey(domain: string, larger: boolean): Request {
  const suffix = larger ? '?larger=true' : '';
  return new Request(`https://cf-favicon.internal/${domain}${suffix}`, { method: 'GET' });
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
