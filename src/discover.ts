import type { Env, IconCandidate, InlineIcon } from './types';
import { isPublicHttpUrl, safeFetch } from './validate';
import { USER_AGENT, numericEnv, parseDataUrl, sizeFromAttribute } from './utils';
import { wellKnownCandidates } from './fallback';

const LINK_RE = /<link\b[^>]*>/gi;
const ATTR_RE = /([a-z][a-z0-9-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;

function parseAttrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(ATTR_RE)) {
    out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  return out;
}

/** 解析图标地址：http(s) 走网络，data:image/* 就地解码；其余一律拒绝 */
function parseIconSource(
  href: string,
  base: string,
  maxBytes: number,
): { url: string; inline?: InlineIcon } | null {
  const value = href.trim();
  if (/^data:/i.test(value)) {
    const inline = parseDataUrl(value, maxBytes);
    if (!inline) return null;
    // url 仅作去重与响应头标识，不参与任何请求
    return { url: `data:${value.slice(0, 96)}`, inline };
  }
  try {
    const u = new URL(value, base);
    return isPublicHttpUrl(u.toString()) ? { url: u.toString() } : null;
  } catch {
    return null;
  }
}

function sortAndDedupe(icons: IconCandidate[]): IconCandidate[] {
  const seen = new Set<string>();
  return icons
    .filter((i) => {
      if (seen.has(i.url)) return false;
      seen.add(i.url);
      return true;
    })
    .sort((a, b) => a.priority - b.priority || b.size - a.size);
}

/** 解析源站 HTML 的 link 标签，返回图标候选与 manifest 地址 */
async function discoverFromHtml(
  domain: string,
  env: Env,
  signal: AbortSignal,
): Promise<{ icons: IconCandidate[]; manifestUrl: string | null }> {
  const base = `https://${domain}/`;
  const icons: IconCandidate[] = [];
  let html = '';

  try {
    const res = await safeFetch(base, {
      signal,
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
    });
    if (!res.ok) return { icons, manifestUrl: null };
    const buf = await res.arrayBuffer();
    if (buf.byteLength > numericEnv(env.MAX_HTML_BYTES, 262144)) return { icons, manifestUrl: null };
    html = new TextDecoder().decode(buf);
  } catch {
    return { icons, manifestUrl: null };
  }

  let manifestUrl: string | null = null;
  for (const match of html.matchAll(LINK_RE)) {
    const attrs = parseAttrs(match[0]);
    const rel = (attrs.rel ?? '').toLowerCase();
    const href = attrs.href;
    if (!href) continue;

    if (rel.includes('manifest')) {
      manifestUrl = parseIconSource(href, base, 0)?.url ?? null;
      continue;
    }
    if (!rel.includes('icon')) continue;

    const parsed = parseIconSource(href, base, numericEnv(env.MAX_ICON_BYTES, 2097152));
    if (!parsed) continue;
    const isApple = rel.includes('apple');
    const isSvg =
      (attrs.type ?? '').includes('svg') ||
      parsed.url.includes('svg') ||
      (parsed.inline?.contentType ?? '').includes('svg');
    const size = sizeFromAttribute(attrs.sizes ?? '') || (isApple ? 180 : 0);
    const priority = isSvg ? 10 : isApple ? 20 : 30;
    icons.push({
      url: parsed.url,
      inline: parsed.inline,
      size,
      source: isApple ? 'apple-touch-icon' : 'html',
      priority,
    });
  }

  return { icons, manifestUrl };
}

/** 解析 web app manifest 的 icons 数组 */
async function discoverFromManifest(
  manifestUrl: string,
  env: Env,
  signal: AbortSignal,
): Promise<IconCandidate[]> {
  try {
    const res = await safeFetch(manifestUrl, {
      signal,
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/manifest+json,application/json' },
    });
    if (!res.ok) return [];
    const text = await res.text();
    if (text.length > 65536) return [];
    const data = JSON.parse(text) as { icons?: Array<{ src?: string; sizes?: string; type?: string }> };
    if (!Array.isArray(data.icons)) return [];

    return data.icons.flatMap((icon) => {
      if (!icon.src) return [];
      const parsed = parseIconSource(icon.src, manifestUrl, numericEnv(env.MAX_ICON_BYTES, 2097152));
      if (!parsed) return [];
      const isSvg =
        (icon.type ?? '').includes('svg') ||
        parsed.url.includes('svg') ||
        (parsed.inline?.contentType ?? '').includes('svg');
      return [{
        url: parsed.url,
        inline: parsed.inline,
        size: sizeFromAttribute(icon.sizes ?? '') || 0,
        source: 'manifest' as const,
        priority: isSvg ? 12 : 40,
      }];
    });
  } catch {
    return [];
  }
}

/** 完整发现链：HTML → manifest → 常见路径，最多返回前 6 个候选 */
export async function discover(
  domain: string,
  env: Env,
  signal: AbortSignal,
): Promise<IconCandidate[]> {
  const { icons, manifestUrl } = await discoverFromHtml(domain, env, signal);
  if (manifestUrl && !signal.aborted) {
    icons.push(...(await discoverFromManifest(manifestUrl, env, signal)));
  }
  icons.push(...wellKnownCandidates(domain));
  return sortAndDedupe(icons).slice(0, 6);
}
