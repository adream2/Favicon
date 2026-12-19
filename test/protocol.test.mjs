// 协议过滤回归测试：{domain} 带不带 http/https 均等价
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
  return new Response(route.body, { status: 200, headers: route.headers ?? {} });
};

const { default: worker } = await import('./dist/worker.mjs');
const env = {
  UPSTREAM_TIMEOUT_MS: '5000', MAX_HTML_BYTES: '262144', MAX_ICON_BYTES: '2097152',
  CACHE_TTL_SUCCESS: '604800', CACHE_TTL_PLACEHOLDER: '3600',
};
const ctx = { waitUntil() {} };
const req = (p) => worker.fetch(new Request(`https://svc.local${p}`), env, ctx);
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(100).fill(0)]);

const ROUTES = {
  'https://github.com/': { body: '<html><head><link rel="icon" href="/favicon.ico"></head></html>' },
  'https://github.com/favicon.ico': { body: PNG, headers: { 'content-type': 'image/x-icon' } },
};

const PATH_INPUTS = [
  '/github.com',
  '/https://github.com',
  '/http://github.com',
  '/https%3A%2F%2Fgithub.com',
  '/https://github.com/',
  '/https://github.com/foo/bar',
  '/HTTPS://GITHUB.COM',
  '/%2F%2Fgithub.com',
];

for (const path of PATH_INPUTS) {
  test(`路径输入 ${path} 自动剥离协议`, async () => {
    routes = { ...ROUTES };
    cacheStore.clear(); calls = [];
    const res = await req(path);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.ok(calls.includes('https://github.com/'), '应请求规范化后的裸域名');
  });
}

const QUERY_INPUTS = [
  '/?domain=github.com',
  '/?domain=https%3A%2F%2Fgithub.com',
  '/?url=http%3A%2F%2Fgithub.com',
  '/?domain=%2F%2Fgithub.com',
];

for (const path of QUERY_INPUTS) {
  test(`查询输入 ${path} 自动剥离协议`, async () => {
    routes = { ...ROUTES };
    cacheStore.clear(); calls = [];
    const res = await req(path);
    assert.equal(res.status, 200);
    assert.ok(calls.includes('https://github.com/'));
  });
}

test('带协议路径 + 尺寸段仍可解析', async () => {
  routes = { ...ROUTES };
  cacheStore.clear(); calls = [];
  const res = await req('/https://github.com/128');
  assert.equal(res.status, 200);
  assert.ok(calls.includes('https://github.com/'));
});

test('带端口仍被拒绝（安全策略）', async () => {
  routes = { ...ROUTES };
  cacheStore.clear();
  assert.equal((await req('/https://github.com:8443')).status, 400);
});
