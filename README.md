# cf-favicon

接口兼容 [favicon.im](https://favicon.im/) 的开源 favicon 服务，原生部署在 Cloudflare Workers。

favicon.im 本身是托管服务、不开源。本项目补齐三件事：**直接返回图片二进制**（不是 JSON URL 或 302）、**完整的源站图标发现链**、**与 favicon.im 一致的三种失败模式**。MIT 许可，零运行时依赖。

## 前端页面

根路径 `/` 是一个开箱即用的演示页（类似 favicon.im）：输入域名实时预览、尺寸切换、示例域名、API 参数表、HTML/cURL/JS 代码示例和一键复制。页面用纯 HTML/CSS/JS 写成，无外部依赖，随 Worker 一起部署。

- 页面文件：`public/index.html`、`public/favicon.svg`
- 由 Workers Static Assets 托管：`wrangler.jsonc` 中的 `assets.directory`，`/` 命中页面，其余路径走 Worker API
- 预览图用相对路径 `/{domain}?size=N`，部署到任意域名都无需改代码

## 特性

- 路径式接口：`/{domain}`，与 favicon.im 完全一致
- 支持源站内嵌图标：`data:image/svg+xml;base64,...` 与 URL-encoded data URI 均可解析
- 发现链：HTML `link[rel*=icon]` → web manifest `icons` → Apple touch icon → 常见路径 → Google S2 → DuckDuckGo → Yandex
- 失败三选一：默认占位图（200）、`throw-error-on-404=true`（404）、`default-avatar=`（302 转址）
- 三层缓存：浏览器 `Cache-Control` + Cloudflare Cache API + 可选 KV
- 安全校验：域名正则白名单、拒绝所有 IP 字面量与非标准端口、逐跳校验重定向、图片 magic bytes 校验、体积与超时限制
- CORS 全开，直接给 `<img>` 用

## 部署

```bash
npm install
npx wrangler login
npx wrangler deploy
```

本地调试：`npm run dev`。配置项在 `wrangler.jsonc`，KV 为可选，取消注释并填入命名空间 ID 即可启用。Cloudflare 免费额度 10 万请求/天，够个人和小站用。

## API

```
GET /{domain}?larger=true&default-avatar={url}&throw-error-on-404=true
```

| 参数 | 位置 | 说明 |
| --- | --- | --- |
| `{domain}` | 路径，必填 | 带不带协议都行：`github.com`、`https://github.com`、`http://github.com`、`//github.com` 等价；也接受带路径/查询的完整 URL，协议一律自动剥离。也支持 `?domain=` / `?url=` |
| `larger` | 查询 | `true` 时目标尺寸 256px，默认 64px |
| `size` / `/{domain}/{size}` | 查询/路径 | 自定义目标尺寸，默认 64（larger 时 256） |
| `default-avatar` | 查询 | 找不到图标时 302 到该 URL，需 URL 编码；仅允许公网 http(s) |
| `throw-error-on-404` | 查询 | `true` 时找不到图标返回 404 |
| `format=json` | 查询 | 返回元数据 JSON，不返回图片 |
| `b64=true` | 查询 | 返回 JSON，含 `base64` 字段（标准 `data:image/...;base64,` URL） |
| `nocache=true` | 查询 | 跳过缓存强制刷新 |
| `GET /health` | 路径 | 健康检查 |

用法：

```html
<img src="https://your-worker.example.com/github.com" alt="GitHub" loading="lazy">
<img src="https://your-worker.example.com/github.com?larger=true" alt="GitHub" loading="lazy">
<img src="https://your-worker.example.com/example.com?default-avatar=https%3A%2F%2Fexample.com%2Ffallback.png" alt="site">
```

```bash
# 拿到可直接塞进 CSS / JSON 的 data URL
curl "https://your-worker.example.com/github.com?b64=true"
# {"domain":"github.com","source":"html","contentType":"image/svg+xml","base64":"data:image/svg+xml;base64,..."}
```

响应头：`Content-Type` 为真实图片类型，`X-Favicon-Source` 标明命中来源，`X-Favicon-Url` 给出原始图标地址。

## 图标来源与回退规则

按顺序尝试，**第一个通过图片校验的立即返回**：

1. 源站 HTML 的 `link[rel~=icon]`（SVG 优先 > Apple touch icon > 普通 icon）；`href` 为 `data:image/*` 时直接就地解码，不发网络请求
2. web manifest 的 `icons[]`
3. `https://{domain}/favicon.ico`、`/apple-touch-icon.png`
4. KV 中上次成功发现的 URL（仅当前面全失败时）
5. Google S2 → DuckDuckGo → Yandex
6. 占位图：确定性生成的首字母 SVG（色相由域名哈希得到）

失败分支优先级：`format=json` 或 `throw-error-on-404=true` → 404 JSON；否则 `default-avatar` → 302；否则占位图 200。

无效域名统一 400 JSON。占位图缓存 1 小时，成功结果缓存 7 天。

## 缓存

- 成功：`Cache-Control: public, max-age=604800, stale-while-revalidate=86400`
- 占位图：`max-age=3600`
- Cloudflare Cache API 按「域名 + 是否 larger」为键，减少回源
- 可选 KV 持久化发现结果，TTL 7 天，作为上游全挂时的兜底

## 安全

- 域名必须匹配标准 FQDN 正则，拒绝 IP 字面量、端口、userinfo、`.local` / `.internal` 等后缀
- 所有出站请求（含每一跳重定向）重新校验目标 URL，只放行 http(s) 标准端口
- 拒绝所有 IP 字面量主机，规避 DNS rebinding 与内网探测
- HTML 上限 256KB，图标上限 2MB，目标尺寸上限 512，整体超时默认 8 秒
- 用 magic bytes 判定图片类型，拒绝把 HTML 错误页或 1×1 像素图当图标返回
- data URI 仅接受 `image/*` 白名单类型，解码后用 magic bytes 复核；`data:text/html` 等非图片类型直接丢弃
- 缓存键包含全部影响响应体的参数变体，避免 `format` / `b64` / 失败模式之间串味
- 所有 SVG 响应带 sandbox CSP，阻止源站 SVG 夹带的脚本执行
- `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`；前端页面见 `public/_headers`

完整审查与风险接受说明见 [SECURITY.md](./SECURITY.md)。

## 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `CACHE_TTL_SUCCESS` | `604800` | 成功响应缓存秒数 |
| `CACHE_TTL_PLACEHOLDER` | `3600` | 占位图缓存秒数 |
| `UPSTREAM_TIMEOUT_MS` | `5000` | 单请求超时预算，实际整体上限取 `max(2×, 8000)` |
| `MAX_HTML_BYTES` | `262144` | HTML 抓取上限 |
| `MAX_ICON_BYTES` | `2097152` | 图标下载上限 |
| `DEFAULT_FAVICON_URL` | — | 预留，当前占位图按域名生成 |

## 限制

- 依赖目标站允许被抓取；反爬严格的站点靠 Google S2 / DuckDuckGo / Yandex 兜底
- 公共图标服务本身有速率限制，大流量场景请自行评估或接入 KV
- `larger=true` 返回的是源站现有最大图标，不会放大或重新编码
- Cloudflare 免费版 10 万请求/天、128MB 内存、单请求 CPU 10ms

## 结构

```
src/
  index.ts      入口、路由、失败处理
  discover.ts   HTML / manifest 图标发现
  fallback.ts   常见路径与公共图标服务
  cache.ts      Cache API / KV 封装
  validate.ts   域名与 URL 安全校验
  utils.ts      图片识别、占位图、响应工具
  types.ts      类型定义
public/
  index.html    前端演示页
  favicon.svg   站点图标
  _headers      静态页面安全响应头
test/
  worker.test.mjs     逻辑测试（mock 出站请求）
  security.test.mjs   安全回归测试
```

## 测试

```bash
npm run typecheck
npm test
```

`npm test` 用 mock 出站请求覆盖 25 个场景：发现链、manifest 解析、data URI（base64 / URL-encoded）、b64 输出、三种失败模式、缓存命中、SSRF 拦截、缓存隔离、SVG CSP 等，不依赖外网。

调研对比见 [RESEARCH.md](./RESEARCH.md)。

## License

MIT
