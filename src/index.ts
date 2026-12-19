import type { Env, FaviconOptions, IconCandidate, ResolvedIcon } from './types';
import { isPublicHttpUrl, normalizeDomain, safeFetch } from './validate';
import {
  USER_AGENT,
  corsHeaders,
  detectImageType,
  isTruthy,
  json,
  numericEnv,
  parseSize,
  placeholderSvg,
  svgHeaders,
  toBase64,
} from './utils';
import { discover } from './discover';
import { thirdPartyCandidates } from './fallback';
import {
  cacheKey,
  readCache,
  readKv,
  ttlPlaceholder,
  ttlSuccess,
  writeCache,
  writeKv,
} from './cache';

function parseOptions(url: URL, env: Env): FaviconOptions | null {
  // 先把整段路径解码：协议里的 // 不能再被 split('/') 切碎
  let rawPath: string;
  try {
    rawPath = decodeURIComponent(url.pathname);
  } catch {
    rawPath = url.pathname;
  }
  rawPath = rawPath.replace(/^\/+/, '');

  let domainInput: string | null = null;
  let pathSize: string | null = null;

  // 带协议的整体输入：/https://github.com 或 /https://github.com/64
  const withScheme = rawPath.match(/^([a-z][a-z0-9+.-]*:\/\/[^/?#]+)(?:\/(\d+))?(?:\/.*)?$/i);
  if (withScheme) {
    domainInput = withScheme[1];
    pathSize = withScheme[2] ?? null;
  } else {
    const segments = rawPath.split('/').filter(Boolean);
    domainInput = segments.length
      ? segments[0]
      : url.searchParams.get('domain') ?? url.searchParams.get('url');
    pathSize = segments[1] ?? null;
  }

  const domain = normalizeDomain(domainInput);
  if (!domain) return null;

  const larger = isTruthy(url.searchParams.get('larger'));
  const size = parseSize(pathSize) || parseSize(url.searchParams.get('size')) || (larger ? 256 : 64);
  const avatar = url.searchParams.get('default-avatar');
  const defaultAvatar = avatar && isPublicHttpUrl(avatar) ? avatar : null;
  const format = url.searchParams.get('format') === 'json' ? 'json' : 'image';

  return {
    domain,
    larger,
    size,
    defaultAvatar,
    throwOn404: isTruthy(url.searchParams.get('throw-error-on-404')),
    format,
    b64: isTruthy(url.searchParams.get('b64')),
    nocache: isTruthy(url.searchParams.get('nocache')),
  };
}

/** 下载并校验单个图标候选；非图片、过大、超时一律丢弃 */
async function fetchIcon(
  url: string,
  signal: AbortSignal,
  env: Env,
  source: IconCandidate['source'],
): Promise<ResolvedIcon | null> {
  try {
    const res = await safeFetch(url, {
      signal,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'image/avif,image/webp,image/png,image/svg+xml,image/*,*/*;q=0.8',
      },
    });
    if (!res.ok) return null;

    const buf = await res.arrayBuffer();
    if (!buf.byteLength || buf.byteLength > numericEnv(env.MAX_ICON_BYTES, 2097152)) return null;

    const bytes = new Uint8Array(buf);
    const contentType = detectImageType(bytes);
    if (!contentType) return null;
    // 过滤 1x1 像素占位图（最小有效 PNG 约 67 字节）
    if (contentType !== 'image/svg+xml' && bytes.length < 67) return null;

    return { bytes, contentType, source, iconUrl: url };
  } catch {
    return null;
  }
}

/** 发现链 → 公共图标服务，逐个尝试直到拿到有效图片 */
async function resolveIcon(
  opts: FaviconOptions,
  env: Env,
  signal: AbortSignal,
): Promise<ResolvedIcon | null> {
  const candidates = [
    ...(await discover(opts.domain, env, signal)),
    ...thirdPartyCandidates(opts.domain, opts.size),
  ];
  for (const candidate of candidates) {
    if (signal.aborted) break;
    if (candidate.inline) {
      return {
        bytes: candidate.inline.bytes,
        contentType: candidate.inline.contentType,
        source: candidate.source,
        iconUrl: candidate.url,
      };
    }
    const icon = await fetchIcon(candidate.url, signal, env, candidate.source);
    if (icon) return icon;
  }
  return null;
}

function handleFailure(
  opts: FaviconOptions,
  env: Env,
  key: Request,
  ctx: ExecutionContext,
): Response {
  const ttl = ttlPlaceholder(env);
  if (opts.format === 'json' || opts.b64 || opts.throwOn404) {
    return json({ error: 'Favicon not found', domain: opts.domain }, 404, env);
  }
  if (opts.defaultAvatar) {
    return new Response(null, {
      status: 302,
      headers: { Location: opts.defaultAvatar, ...corsHeaders(env), 'Cache-Control': `public, max-age=${ttl}` },
    });
  }

  const res = new Response(placeholderSvg(opts.domain), {
    status: 200,
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      ...corsHeaders(env),
      ...svgHeaders(),
      'Cache-Control': `public, max-age=${ttl}, stale-while-revalidate=86400`,
      'X-Favicon-Source': 'placeholder',
    },
  });
  writeCache(key, res.clone(), ttl, ctx);
  return res;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(env) });
    }
    if (request.method !== 'GET') {
      return json({ error: 'Method Not Allowed' }, 405, env);
    }

    const url = new URL(request.url);
    if (url.pathname === '/health') {
      return json({ status: 'ok' }, 200, env);
    }
    // 浏览器自动请求 /favicon.ico 时不要把它当成域名去抓取
    if (url.pathname === '/favicon.ico') {
      return new Response(placeholderSvg('f'), {
        status: 200,
        headers: { 'Content-Type': 'image/svg+xml', ...corsHeaders(env), ...svgHeaders() },
      });
    }

    const opts = parseOptions(url, env);
    if (!opts) {
      return json({ error: 'Invalid or missing domain' }, 400, env);
    }

    const key = cacheKey(opts.domain, opts);
    if (!opts.nocache) {
      const hit = await readCache(key);
      if (hit) return hit;
    }

    const controller = new AbortController();
    const budget = numericEnv(env.UPSTREAM_TIMEOUT_MS, 5000) * 2;
    const timer = setTimeout(() => controller.abort(), Math.max(budget, 8000));

    try {
      let icon = await resolveIcon(opts, env, controller.signal);

      // KV 里上次成功发现的 URL 作为额外回退
      if (!icon) {
        const cachedUrl = await readKv(env, opts.domain);
        if (cachedUrl && isPublicHttpUrl(cachedUrl)) {
          icon = await fetchIcon(cachedUrl, controller.signal, env, 'html');
        }
      }

      if (!icon) return handleFailure(opts, env, key, ctx);

      // data URI 不写入 KV：下次无法按 HTTP URL 校验，且会浪费 KV 空间
      if (!icon.iconUrl.startsWith('data:')) writeKv(env, opts.domain, icon.iconUrl, ctx);
      const ttl = ttlSuccess(env);

      if (opts.format === 'json' || opts.b64) {
        return json(
          {
            domain: opts.domain,
            source: icon.source,
            iconUrl: icon.iconUrl,
            contentType: icon.contentType,
            bytes: icon.bytes.length,
            ...(opts.b64
              ? {
                  href: icon.iconUrl,
                  base64: `data:${icon.contentType};base64,${toBase64(icon.bytes)}`,
                }
              : {}),
          },
          200,
          env,
        );
      }

      const res = new Response(icon.bytes, {
        status: 200,
        headers: {
          'Content-Type': icon.contentType,
          ...corsHeaders(env),
          ...(icon.contentType === 'image/svg+xml' ? svgHeaders() : {}),
          'Cache-Control': `public, max-age=${ttl}, stale-while-revalidate=86400`,
          'X-Favicon-Source': icon.source,
          'X-Favicon-Url': icon.iconUrl,
        },
      });
      if (!opts.nocache) writeCache(key, res.clone(), ttl, ctx);
      return res;
    } finally {
      clearTimeout(timer);
    }
  },
};
