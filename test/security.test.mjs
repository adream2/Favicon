// 安全回归测试：缓存隔离、SVG 内容隔离、SSRF、开放重定向边界
import { test } from 'node:test';
import assert from 'node:assert/strict';

let routes = {};
const cacheStore = new Map();

globalThis.caches = {
  default: {
    match: async (req) => cacheStore.get(req.url) ?? null,
    put: async (req, res) => { cacheStore.set(req.url, res.clone()); },
  },
};

let calls = [];
globalThis.fetch = async (input) => {
  const url = typeof input === 'string' ? input : input.url;
  calls.push(url);
  const route = routes[url];
  if (!route) return new Response('not found', { status: 404 });
  return new Response(route.body, { status: route.status ?? 200, headers: route.headers ?? {} });
};

const { default: worker } = await import('./dist/worker.mjs');
const env = {
  UPSTREAM_TIMEOUT_MS: '5000', MAX_HTML_BYTES: '262144', MAX_ICON_BYTES: '2097152',
  CACHE_TTL_SUCCESS: '604800', CACHE_TTL_PLACEHOLDER: '3600',
};
const ctx = { waitUntil() {} };
const req = (p) => worker.fetch(new Request(`https://svc.local${p}`), env, ctx);
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(100).fill(0)]);
const EVIL_SVG = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';

function reset(map) {
  routes = map;
  calls = [];
  cacheStore.clear();
}

test('缓存键隔离：图片缓存不得污染 format=json 响应', async () => {
  reset({
    'https://a.example/': { body: '<html><head><link rel="icon" href="/favicon.ico"></head></html>' },
    'https://a.example/favicon.ico': { body: PNG, headers: { 'content-type': 'image/x-icon' } },
  });
  const img = await req('/a.example');
  assert.equal(img.headers.get('content-type'), 'image/png');

  const json = await req('/a.example?format=json');
  assert.equal(json.headers.get('content-type'), 'application/json; charset=utf-8');
  const data = await json.json();
  assert.equal(data.contentType, 'image/png');
});

test('缓存键隔离：占位图缓存不得吞掉 throw-error-on-404', async () => {
  reset({});
  const placeholder = await req('/b.example');
  assert.equal(placeholder.headers.get('x-favicon-source'), 'placeholder');

  const notFound = await req('/b.example?throw-error-on-404=true');
  assert.equal(notFound.status, 404);
});

test('缓存键隔离：占位图缓存不得吞掉 default-avatar 的 302', async () => {
  reset({});
  await req('/c.example');
  const redirect = await req('/c.example?default-avatar=https%3A%2F%2Fexample.com%2Ffallback.png');
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get('location'), 'https://example.com/fallback.png');
});

test('缓存键隔离：图片缓存不得污染 b64 响应', async () => {
  reset({
    'https://d.example/': { body: '<html><head><link rel="icon" href="/favicon.ico"></head></html>' },
    'https://d.example/favicon.ico': { body: PNG, headers: { 'content-type': 'image/x-icon' } },
  });
  await req('/d.example');
  const b64 = await req('/d.example?b64=true');
  assert.equal(b64.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.match((await b64.json()).base64, /^data:image\/png;base64,/);
});

test('SVG 响应带 sandbox CSP，阻止内联脚本执行', async () => {
  reset({
    'https://svg.example/': { body: '<html><head><link rel="icon" href="/icon.svg"></head></html>' },
    'https://svg.example/icon.svg': { body: EVIL_SVG, headers: { 'content-type': 'image/svg+xml' } },
  });
  const res = await req('/svg.example');
  assert.equal(res.headers.get('content-security-policy'), "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  assert.match(await res.text(), /<script>/, '字节原样透传，靠 CSP 阻断执行');
});

test('data URI 内嵌 SVG 同样带 sandbox CSP', async () => {
  const dataSvg = 'data:image/svg+xml;base64,' + Buffer.from(EVIL_SVG).toString('base64');
  reset({
    'https://datasvg.example/': { body: `<html><head><link rel="icon" href="${dataSvg}"></head></html>` },
  });
  const res = await req('/datasvg.example');
  assert.equal(res.headers.get('content-security-policy'), "default-src 'none'; style-src 'unsafe-inline'; sandbox");
});

test('占位图带 sandbox CSP', async () => {
  reset({});
  const res = await req('/noicon.example');
  assert.equal(res.headers.get('x-favicon-source'), 'placeholder');
  assert.equal(res.headers.get('content-security-policy'), "default-src 'none'; style-src 'unsafe-inline'; sandbox");
});

test('SSRF：重定向到内网地址不被跟随', async () => {
  reset({
    'https://redir.example/': { body: 'x', status: 302, headers: { location: 'http://192.168.1.1/admin' } },
  });
  await req('/redir.example');
  assert.ok(!calls.some((u) => u.includes('192.168.1.1')));
});

test('SSRF：data: 重定向不被跟随', async () => {
  reset({
    'https://redir2.example/': { body: 'x', status: 302, headers: { location: 'data:text/html,x' } },
  });
  await req('/redir2.example');
  assert.ok(!calls.some((u) => u.startsWith('data:')));
});

test('default-avatar 拒绝 data:/javascript:/内网，仅允许公网 http(s)', async () => {
  reset({});
  for (const evil of ['data:text/html,x', 'javascript:alert(1)', 'http://127.0.0.1/admin']) {
    const r = await req('/z.example?default-avatar=' + encodeURIComponent(evil));
    assert.equal(r.status, 200, `${evil} 应被忽略并回退占位图`);
    assert.equal(r.headers.get('location'), null);
  }
});

test('size 超上限被拒绝，不放大到第三方 URL', async () => {
  reset({
    'https://size.example/': { body: '<html></html>' },
  });
  await req('/size.example?size=999999999999999999');
  assert.ok(!calls.some((u) => u.includes('sz=999999999999999999')));
});

test('非法域名与编码变形被拒绝', async () => {
  reset({});
  for (const d of ['a..com', '-bad.com', 'bad-.com', '127.0.0.1', 'localhost:8080']) {
    assert.equal((await req('/' + encodeURIComponent(d))).status, 400, d);
  }
});
