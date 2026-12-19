import { test } from 'node:test';
import assert from 'node:assert/strict';

let calls = [];
let routes = {};
const cacheStore = new Map();

globalThis.caches = {
  default: {
    match: async (req) => cacheStore.get(req.url) ?? null,
    put: async (req, res) => {
      cacheStore.set(req.url, res.clone());
    },
  },
};

globalThis.fetch = async (input) => {
  const url = typeof input === 'string' ? input : input.url;
  calls.push(url);
  const route = routes[url];
  if (!route) return new Response('not found', { status: 404 });
  return new Response(route.body, {
    status: route.status ?? 200,
    headers: route.headers ?? {},
  });
};

const { default: worker } = await import('./dist/worker.mjs');

const env = {
  UPSTREAM_TIMEOUT_MS: '5000',
  MAX_HTML_BYTES: '262144',
  MAX_ICON_BYTES: '2097152',
  CACHE_TTL_SUCCESS: '604800',
  CACHE_TTL_PLACEHOLDER: '3600',
};
const ctx = { waitUntil() {} };

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16"/></svg>';
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(100).fill(0)]);

function reset(routeMap) {
  calls = [];
  routes = routeMap;
  cacheStore.clear();
}

function request(path) {
  return worker.fetch(new Request(`https://svc.local${path}`), env, ctx);
}

test('从 HTML link[rel=icon] 发现图标并直接返回二进制', async () => {
  reset({
    'https://github.com/': {
      body: '<html><head><link rel="icon" href="/fav.svg" type="image/svg+xml" sizes="any"></head></html>',
    },
    'https://github.com/fav.svg': { body: SVG, headers: { 'content-type': 'image/svg+xml' } },
  });
  const res = await request('/github.com');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/svg+xml');
  assert.equal(res.headers.get('x-favicon-source'), 'html');
  assert.match(await res.text(), /<svg/);
  assert.ok(calls.includes('https://github.com/fav.svg'));
});

test('解析 web manifest 的 icons 数组', async () => {
  reset({
    'https://example.com/': {
      body: '<html><head><link rel="manifest" href="/site.webmanifest"></head></html>',
    },
    'https://example.com/site.webmanifest': {
      body: JSON.stringify({ icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }] }),
    },
    'https://example.com/icon-192.png': { body: PNG, headers: { 'content-type': 'image/png' } },
  });
  const res = await request('/example.com');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-favicon-source'), 'manifest');
  assert.equal(res.headers.get('content-type'), 'image/png');
});

test('源站与第三方全失败时返回占位图，且命中缓存', async () => {
  reset({});
  const first = await request('/nothing.example');
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
  assert.equal(first.headers.get('x-favicon-source'), 'placeholder');
  assert.match(first.headers.get('cache-control'), /max-age=3600/);

  const callCount = calls.length;
  const second = await request('/nothing.example');
  assert.equal(second.status, 200);
  assert.equal(calls.length, callCount, '第二次请求应完全命中缓存');
});

test('throw-error-on-404=true 返回 404 JSON', async () => {
  reset({});
  const res = await request('/nothing.example?throw-error-on-404=true');
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: 'Favicon not found', domain: 'nothing.example' });
});

test('default-avatar 触发 302 到指定 URL', async () => {
  reset({});
  const avatar = encodeURIComponent('https://cdn.example.com/fallback.png');
  const res = await request(`/nothing.example?default-avatar=${avatar}`);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), 'https://cdn.example.com/fallback.png');
});

test('非法域名与内网地址返回 400', async () => {
  reset({});
  assert.equal((await request('/not-a-domain')).status, 400);
  assert.equal((await request('/127.0.0.1')).status, 400);
  assert.equal((await request('/localhost:8080')).status, 400);
});

test('SSRF：HTML 中的内网图标 URL 永不发起请求', async () => {
  reset({
    'https://victim.example/': {
      body: '<html><head><link rel="icon" href="http://192.168.1.1/admin"></head></html>',
    },
  });
  await request('/victim.example');
  assert.ok(!calls.some((u) => u.includes('192.168.1.1')), '内网地址不应被请求');
});

test('format=json 返回元数据而非图片', async () => {
  reset({
    'https://json.example/': {
      body: '<html><head><link rel="icon" href="/favicon.ico"></head></html>',
    },
    'https://json.example/favicon.ico': { body: PNG, headers: { 'content-type': 'image/x-icon' } },
  });
  const res = await request('/json.example?format=json');
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.domain, 'json.example');
  assert.equal(data.source, 'html');
  assert.equal(data.contentType, 'image/png');
});

test('第三方源回退：源站无图标时走 Google S2', async () => {
  reset({
    'https://fallback.example/': { body: '<html><head></head></html>' },
    'https://www.google.com/s2/favicons?domain=fallback.example&sz=64': {
      body: PNG,
      headers: { 'content-type': 'image/png' },
    },
  });
  const res = await request('/fallback.example');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-favicon-source'), 'google');
});

test('支持 HTML 中 base64 编码的 data:image/svg+xml', async () => {
  const inlineSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="8"/></svg>';
  const dataUrl = `data:image/svg+xml;base64,${Buffer.from(inlineSvg).toString('base64')}`;
  reset({
    'https://inline.example/': {
      body: `<html><head><link rel="icon" href="${dataUrl}" type="image/svg+xml"></head></html>`,
    },
  });
  const res = await request('/inline.example');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/svg+xml');
  assert.equal(res.headers.get('x-favicon-source'), 'html');
  assert.match(await res.text(), /<circle/);
  assert.ok(!calls.some((u) => u.startsWith('data:')), 'data URI 不应发起网络请求');
});

test('支持 HTML 中 URL-encoded 的 data:image/svg+xml', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="8" height="8"/></svg>';
  const dataUrl = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  reset({
    'https://encoded.example/': {
      body: `<html><head><link rel="icon" href="${dataUrl}"></head></html>`,
    },
  });
  const res = await request('/encoded.example');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-favicon-source'), 'html');
  assert.match(await res.text(), /<rect/);
});

test('b64=true 返回可直接使用的 data URL', async () => {
  reset({
    'https://b64.example/': { body: '<html><head><link rel="icon" href="/favicon.ico"></head></html>' },
    'https://b64.example/favicon.ico': { body: PNG, headers: { 'content-type': 'image/x-icon' } },
  });
  const res = await request('/b64.example?b64=true');
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.match(data.base64, /^data:image\/png;base64,/);
  assert.equal(Buffer.from(data.base64.split(',')[1], 'base64').length, PNG.length);
});

test('非图片 data URI 被拒绝，回退到占位图', async () => {
  reset({
    'https://bad.example/': {
      body: '<html><head><link rel="icon" href="data:text/html,%3Cscript%3Ealert(1)%3C/script%3E"></head></html>',
    },
  });
  const res = await request('/bad.example');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-favicon-source'), 'placeholder');
});
