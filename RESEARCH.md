# 调研：可部署到 Cloudflare 的 favicon.im 类开源项目

调研时间：2026-12-19

## 结论

**没有完全匹配的项目。**

favicon.im 官方 API 页 FAQ 原文：

> Can I self-host this API? — The Favicon.im API is a hosted service. For self-hosting needs, check open-source alternatives on GitHub.

即官方不开源。GitHub 上 `favicon-im/favicon.im` 为 404。

Cloudflare 生态里有若干接近实现，但没有一个同时满足下面五条：

1. 原生 Cloudflare Workers / Pages 部署
2. 路径式 `/{domain}` **直接返回图片二进制**（不是 JSON URL，也不是 302）
3. 完整源站发现链：HTML `link[rel*=icon]` → manifest → Apple touch icon → `/favicon.ico`
4. favicon.im 的三种失败模式：占位图 / `throw-error-on-404` / `default-avatar`
5. 明确的开源许可证

因此本项目 `cf-favicon` 补齐了这块空缺。

## 完全匹配判定

| 项目 | 原生 CF | 直接出图 | 完整发现链 | 三种失败模式 | 开源许可 | 判定 |
| --- | --- | --- | --- | --- | --- | --- |
| faviconsnap | 是 | 否（默认 JSON，redirect 才跳） | 是 | 否 | MIT | 部分 |
| searxico-worker | 是 | 是 | 是（6 级） | 否 | 未标注 | 部分 |
| get-favicon（TokenshipAI-HQ） | 是 | 是 | 否（仅 ico + Google S2） | 否 | MIT | 部分 |
| bestZwei/get-favicon | 是 | 是 | 否（纯聚合公共 API） | 否 | 未标注，仅称学习演示 | 部分 |
| Favifetch | 是 | 否（只返回 JSON 元数据） | 是 | 否 | Apache-2.0 / MIT | 不匹配 |
| favicon-fetcher | 是 | 是 | 是 | 否 | 个人非商用 / 商用付费 | 部分，许可受限 |
| website-icons-proxy | 是 | 是 | 部分（HTML + ico） | 否 | MIT | 部分 |
| **cf-favicon（本项目）** | 是 | 是 | 是 | 是 | MIT | 匹配 |

## Cloudflare 原生候选详情

### 1. faviconsnap

- 仓库：https://github.com/websitesnap/faviconsnap
- 许可证：MIT
- 核心功能：HTML `link` 解析 → 标准路径 → Apple touch → Google S2 / Yandex；JSON 与 redirect 两种响应格式；CORS
- 部署：`./deploy.sh` 智能脚本自动建 KV，或 `cp wrangler.toml.example wrangler.toml && wrangler deploy`
- API：`GET /api/favicon?url=&size=(16|32|64|128)&format=(json|redirect)&nocache=`
  - JSON 返回 `{ success, favicon, size, source, cached, cacheSource, cachedAt }`
  - `format=redirect` 返回 302 到图标 URL
- 缓存：三层，浏览器 1–2h → Edge 1h → KV 7d；声称 95%+ 命中率
- 限制：默认不直接返回图片；免费版 100K 请求/天；KV 约 $1.5/月

### 2. searxico-worker

- 仓库：https://github.com/Aetherinox/searxico-worker
- 许可证：README 未标注
- 核心功能：为 SearXNG 设计但可独立使用。六级优先级：自托管 CDN 仓库 → URL override 表 → SVG override 表 → Google/Yandex/DuckDuckGo/FaviconKit/Allesedv → 站点代码扫描 → 默认图标。自带限流（每日 / 每毫秒）、激进节流、IP 黑名单、CORS 头
- 部署：Cloudflare Deploy 按钮或 `wrangler publish`；支持自定义域名
- API：`GET /{domain}` 或 `/{domain}/{size}`，默认 32px
- 缓存：依赖 Cloudflare CDN，无显式 KV 层
- 限制：功能多但代码偏老、配置项杂；无 favicon.im 风格失败参数；免费版 100K 请求/天、1000 请求/分、128MB 内存、10ms CPU

### 3. get-favicon（TokenshipAI-HQ / 原 lingjistudio）

- 仓库：https://github.com/TokenshipAI-HQ/get-favicon
- 许可证：MIT
- 核心功能：轻量代理，`/{domain}` 或 `/?domain=`，直接返回图片
- 部署：`npm install && npm run deploy`
- API：`GET /{domain}` / `GET /?domain={domain}`
- 缓存：Cloudflare Cache API；成功 7 天，占位图 1 小时
- 回退：`https://{domain}/favicon.ico` → Google S2 → 默认占位 SVG
- 限制：**不解析 HTML link 和 manifest**，只要站点把图标放在非标准路径就抓不到；无 SSRF 校验说明

### 4. bestZwei/get-favicon

- 仓库：https://github.com/bestZwei/get-favicon
- 许可证：未标注，README 明确「仅作学习和演示用途，请勿用于商业用途或大规模抓取」
- 核心功能：Cloudflare Pages Functions，聚合 Google / DuckDuckGo / Yandex / favicon.im 四源，`auto` 顺序降级
- 部署：`wrangler pages project create` + `wrangler pages publish .`；另有 Docker 版
- API：`/?domain=&sz=&provider=(auto|google|duckduckgo|yandex|favicon_im)`，直接返回图片；响应头 `X-Favicon-Provider`
- 缓存：7 天，含 `stale-while-revalidate`
- 限制：依赖 favicon.im 作为上游之一；不解析源站 HTML；免责声明限制商用

### 5. Favifetch

- 仓库：https://github.com/snuffyDev/Favifetch
- 许可证：Apache-2.0 / MIT 双许可
- 核心功能：抓取站点图标 URL 与 web manifest 元数据
- 部署：Workers，`wrangler.toml` + TypeScript
- API：`GET /get?url=`，返回 `{ icon_urls, manifest_icons, manifest_url, name, theme_color }`
- 缓存：无明确说明
- 限制：只返回元数据，需要客户端自己再请求图标；不做图片校验和回退

### 6. favicon-fetcher

- 仓库：https://github.com/kaerez/favicon-fetcher
- 许可证：**个人非商用 / 商用双授权**。免费许可禁止公司使用、禁止提供给他人访问的网站、禁止教育/研究用途、禁止 SaaS。商用需联系作者购买
- 核心功能：HTML 深度解析（含 www 与重定向）→ `/favicon.ico`；最佳尺寸匹配；直接代理图片或返回 base64 JSON；SSRF 防护、超时、限流
- 部署：Deploy to Cloudflare 按钮，需手动配 KV 与 API key secrets；另有 Docker/Heroku/GCP 版
- API：`GET /?domain=&s=&m=&b64=&key=`，参数大小写不敏感，支持 header 传参
- 缓存：Workers KV（CF 版）/ Redis 或内存（Docker 版），TTL 默认 24h
- 限制：许可证是最大坑；免费版不可用于对外服务

### 7. website-icons-proxy

- 仓库：https://github.com/camellia-app/website-icons-proxy
- 许可证：MIT
- 核心功能：请求 `https://{domain}/` 取 HTML → 解析 `head > link[rel~=icon]` → 按 `sizes` / `type` 从大到小下载 → 失败回退 `/favicon.ico`
- 部署：`npm ci && npx wrangler dev`，`wrangler.toml` + webpack
- API：`GET /favicon?domain=`，返回最大图标
- 缓存：Cloudflare CDN 缓存
- 限制：无公共图标服务兜底；无失败参数；无 SSRF 校验

## 非 Cloudflare 原生（可参考实现，需自行迁移）

| 项目 | 仓库 | 许可证 | 技术栈 | 要点 |
| --- | --- | --- | --- | --- |
| besticon | mat/besticon（及 freeformz 等 fork） | MIT | Go | 老牌方案。`/icon?url=&size=32..50..100&formats=&fallback_icon_url=` 与 `/allicons.json`；找不到时生成字母图标；Docker / 单二进制；Prometheus 指标。不能直接跑在 Workers |
| vemetric/favicon-api | vemetric/favicon-api | LICENSE 文件存在，类型未核实 | Bun + Hono + TypeScript | 多源发现 + 图片处理（缩放/转格式）+ Google S2 兜底；**自身无缓存**，README 明确建议在前面挂 Cloudflare / BunnyCDN；Docker 部署 |
| R0GGER/favicon-api | R0GGER/favicon-api | 未核实 | Node + Docker | 10+ 图标源 + 5 个 CDN 图标目录，并行 race + LRU/磁盘缓存，可配 besticon sidecar；功能最全但最重 |
| VeteranBoLuo/favicon-api | VeteranBoLuo/favicon-api | MIT | Node.js 零依赖 | 页面元数据 → `/favicon.ico` → 公共源；拒绝 HTML 与 1×1 假图；内存 TTL + ETag/304；SSRF 防护逐跳校验；`GET /?url=` |
| faser | pirsch-analytics/faser | MIT | Go | 自托管带缓存的 favicon server，`/?url=&size=&fallback=`；磁盘缓存目录 + 默认图标；Docker 部署 |

## 选型建议

- 只要「能出图、能自托管、MIT」：选 **get-favicon**，代码最轻，改起来最快。
- 要三层缓存与 JSON 元数据：选 **faviconsnap**，但要把默认 JSON 改成直接出图。
- 要强安全与限流：参考 **searxico-worker** 或 **favicon-fetcher**（后者许可证有商用限制）。
- 要接口替身、三种失败模式、完整发现链且能商用：**用本项目 cf-favicon**。

## favicon.im 原服务行为（用作对齐基准）

- 端点：`https://a.favicon.im/{domain}`，`larger=true` 最大 256px，默认约 32px
- 参数：`larger`、`default-avatar`（URL 编码，失败时 302）、`throw-error-on-404=true`
- 来源顺序：HTML link tags → web manifest → Apple touch icons → `/favicon.ico` → Google favicon service
- 缓存：官方称 24 小时
- 限制：有速率限制，未公开具体数值；返回的 `Content-Type` 偶有与实际格式不符的情况
