import type { Env } from './types';

export const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 CfFavicon/1.0';

export function corsHeaders(env?: Env): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  };
}

/**
 * SVG 是活动内容：源站图标可能夹带 <script>/<foreignObject>/外部引用。
 * 作为 <img> 加载时浏览器本就不执行脚本，但直开 URL 或 <object> 嵌入会执行。
 * 统一加 sandbox CSP，把 SVG 降级为纯静态图像，同时允许内联样式保证兼容。
 */
export const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

export function svgHeaders(): Record<string, string> {
  return { 'Content-Security-Policy': SVG_CSP };
}

export function json(data: unknown, status = 200, env?: Env): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders(env) },
  });
}

export function isTruthy(value: string | null): boolean {
  return value === 'true' || value === '1' || value === 'yes';
}

/** 目标尺寸上限 512：与 favicon.im 的 larger 上限一致，防止参数放大与 URL 膨胀 */
export const MAX_SIZE = 512;

export function parseSize(value: string | null): number {
  const n = Number.parseInt(value ?? '', 10);
  if (!Number.isFinite(n) || n <= 0 || n > MAX_SIZE) return 0;
  return n;
}

/** 从 sizes="32x32" / sizes="any" 中取数字 */
export function sizeFromAttribute(value: string): number {
  const m = value.match(/(\d{1,4})/);
  return m ? Number(m[1]) : 0;
}

function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (c) =>
    ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c] ?? c,
  );
}

/** 确定性占位图：按域名生成色相与首字母 */
export function placeholderSvg(domain: string): string {
  const letter = (domain[0] ?? '?').toUpperCase();
  let hue = 7;
  for (const ch of domain) hue = (hue * 31 + ch.charCodeAt(0)) % 360;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64"><rect width="64" height="64" rx="12" fill="hsl(${hue} 62% 42%)"/><text x="32" y="44" text-anchor="middle" font-family="system-ui,sans-serif" font-size="36" font-weight="600" fill="#fff">${escapeXml(letter)}</text></svg>`;
}

/** 用 magic bytes 判定真实图片类型，避免把 HTML 错误页当图标返回 */
export function detectImageType(bytes: Uint8Array): string | null {
  if (bytes.length < 4) return null;
  const b = bytes;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif';
  if (b[0] === 0x00 && b[1] === 0x00 && (b[2] === 0x01 || b[2] === 0x02) && b[3] === 0x00)
    return 'image/x-icon';
  if (
    b.length >= 12 &&
    String.fromCharCode(b[0], b[1], b[2], b[3]) === 'RIFF' &&
    String.fromCharCode(b[8], b[9], b[10], b[11]) === 'WEBP'
  )
    return 'image/webp';

  const head = new TextDecoder().decode(b.slice(0, 512)).trimStart();
  if (head.startsWith('<svg') || head.startsWith('<?xml')) return 'image/svg+xml';
  return null;
}

const ALLOWED_DATA_IMAGE_TYPES = new Set([
  'image/svg+xml',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/x-icon',
  'image/vnd.microsoft.icon',
]);

/** 解析 data:image/... URI（base64 或 URL-encoded），并用 magic bytes 复核声明类型 */
export function parseDataUrl(
  raw: string,
  maxBytes = 2097152,
): { bytes: Uint8Array; contentType: string } | null {
  const m = raw.trim().match(/^data:([a-z0-9+.\-]+\/[a-z0-9+.\-]+)?(;base64)?,([\s\S]*)$/i);
  if (!m) return null;
  const declared = (m[1] ?? '').toLowerCase();
  if (!ALLOWED_DATA_IMAGE_TYPES.has(declared)) return null;

  try {
    let bytes: Uint8Array;
    if (m[2]) {
      const binary = atob(m[3].replace(/\s+/g, ''));
      bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    } else {
      bytes = new TextEncoder().encode(decodeURIComponent(m[3]));
    }
    if (!bytes.length || bytes.length > maxBytes) return null;

    const detected = detectImageType(bytes);
    if (!detected) return null;
    return { bytes, contentType: detected };
  } catch {
    return null;
  }
}

/** 分块 base64 编码，避免大图标撑爆调用栈 */
export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function numericEnv(value: string | undefined, fallback: number): number {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
