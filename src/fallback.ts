import type { IconCandidate } from './types';

/** 源站常见路径，优先级低于 HTML 声明但高于第三方服务 */
export function wellKnownCandidates(domain: string): IconCandidate[] {
  return [
    { url: `https://${domain}/favicon.ico`, size: 32, source: 'well-known', priority: 60 },
    {
      url: `https://${domain}/apple-touch-icon.png`,
      size: 180,
      source: 'apple-touch-icon',
      priority: 65,
    },
  ];
}

/** 公共图标服务，前三个逐个尝试；全部失败才走占位图 */
export function thirdPartyCandidates(domain: string, size: number): IconCandidate[] {
  const d = encodeURIComponent(domain);
  return [
    {
      url: `https://www.google.com/s2/favicons?domain=${d}&sz=${size}`,
      size,
      source: 'google',
      priority: 100,
    },
    {
      url: `https://icons.duckduckgo.com/ip3/${d}.ico`,
      size: 32,
      source: 'duckduckgo',
      priority: 110,
    },
    {
      url: `https://favicon.yandex.net/favicon/${d}`,
      size: 32,
      source: 'yandex',
      priority: 120,
    },
  ];
}
