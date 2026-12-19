# 安全审查报告

审查日期：2026-12-19
范围：`src/*.ts`、`public/index.html`、`wrangler.jsonc`
方法：静态代码审查 + mock 出站请求的可执行探针复现

## 结论

发现并修复 **2 个高危、1 个中危、1 个低危**问题。修复后 25 项测试全过。

## 已修复问题

### 1. 高危 — 缓存键混淆导致响应串味

**问题**：`cacheKey` 原先只按 `域名 + larger` 生成，但 `format=json`、`b64=true`、`throw-error-on-404`、`default-avatar` 都会改变响应体。探针复现：

```
先 GET /a.example            → image/png（写入缓存）
再 GET /a.example?format=json → image/png（命中缓存，期望 JSON）
先 GET /b.example            → 占位图 200（写入缓存）
再 GET /b.example?throw-error-on-404=true → 200（期望 404）
```

**影响**：调用方拿不到声明格式的响应；失败语义被缓存吞掉，前端 `onerror` 回退失效。

**修复**：缓存键纳入全部影响响应体的变体（domain / larger / size / format / b64 / throwOn404 / defaultAvatar）。见 `src/cache.ts` 的 `CacheVariant`。

### 2. 高危 — SVG 图标内容注入（XSS）

**问题**：源站 SVG 与 `data:image/svg+xml` 内嵌图标里的 `<script>`、`<foreignObject>` 原样透传，响应无 CSP。探针复现：

```
GET /svg.example → 含 <script>alert(1)</script> 的 SVG，Content-Security-Policy: null
```

作为 `<img>` 加载时浏览器不执行脚本，但直开 URL、`<object>` 嵌入或被跨站以活动内容方式引用时会执行。favicon 服务本质是代理第三方内容，必须假设内容恶意。

**修复**：所有 SVG 响应统一加 `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`。`sandbox` 把 SVG 降级为纯静态图像，保留内联样式兼容。字节仍原样透传，靠 CSP 阻断执行。见 `src/utils.ts` 的 `SVG_CSP`。

### 3. 中危 — `size` 参数无上限

**问题**：`parseSize` 只检查正数，超大值会原样拼进 Google S2 的 `sz=` 参数，造成 URL 膨胀和无意义上游请求。

**修复**：上限 512（与 favicon.im 的 larger 上限一致），超限按未指定处理。

### 4. 低危 — 前端页面缺安全响应头

**问题**：静态页面由 Workers Static Assets 托管，未显式设置 CSP、frame 策略。

**修复**：`public/_headers` 增加 CSP、`X-Frame-Options: DENY`、`Referrer-Policy` 等头。

## 已确认的防护有效

| 攻击面 | 验证结果 |
| --- | --- |
| 内网 IP 作域名 | 400 拒绝 |
| HTML 中 `http://192.168.1.1` 图标链接 | 从不发起请求 |
| 重定向到内网地址 | 逐跳校验，不跟随 |
| 重定向到 `data:` / `file:` | 不跟随 |
| `default-avatar` 传 `data:` / `javascript:` / 内网 URL | 忽略并回退占位图 |
| 域名格式变形（`a..com`、前后连字符、端口、userinfo） | 400 拒绝 |
| 图片内容伪装（HTML 错误页 / 1×1 像素） | magic bytes + 体积校验拒绝 |
| 前端 XSS | 无 innerHTML/eval/document.write，用户输入经正则白名单后才进 `img.src`，文本一律 `textContent` |
| 非 GET 方法 | 405 |

## 已知限制与风险接受

1. **开放重定向（设计行为）**：`default-avatar` 允许任意公网 http(s) URL 作为失败跳转目标。这是 favicon.im 兼容参数，调用方需自行保证传入可信 URL。已禁止非 http(s)、内网、IP 字面量。

2. **DNS rebinding**：`isPublicHttpUrl` 校验域名字符串格式，不做 DNS 解析后 IP 校验。Cloudflare Workers 出站 fetch 不经过用户内网，实际风险低；若部署环境允许访问内网，需额外加锁。

3. **SVG 字节透传**：CSP 能阻止脚本执行，但 SVG 仍以原始字节返回。若需更强的净化，应对 SVG 做白名单重写（成本高，当前场景收益有限）。

4. **无速率限制**：依赖 Cloudflare 平台额度（免费版 10 万请求/天）。对外公共服务建议加 Cloudflare Rate Limiting 规则。

5. **缓存投毒**：Cache API 键不含 Host，但使用固定内部域名，不受 Host 头污染。
