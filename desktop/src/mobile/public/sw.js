const cachePrefix = "transmit-static-";
const cacheName = cachePrefix + "v1";

self.addEventListener("activate", event => {
    event.waitUntil((async () => {
        const names = await caches.keys();
        await Promise.all(names.filter(name => name.startsWith(cachePrefix) && name !== cacheName)
            .map(name => caches.delete(name)));
        await self.clients.claim();
    })());
});

async function asset(request) {
    let cache;
    try {
        cache = await caches.open(cacheName);
        const hit = await cache.match(request);
        if (hit) return hit;
    } catch { /* 禁用存储时继续使用网络 */ }
    const response = await fetch(request);
    if (cache && response.ok && !response.redirected && response.headers.get("cache-control")?.includes("immutable")) {
        try {
            await cache.put(request, response.clone());
            const entries = await cache.keys();
            await Promise.all(entries.slice(0, -16).map(key => cache.delete(key)));
        } catch { /* 缓存空间不足也不影响收发 */ }
    }
    return response;
}

self.addEventListener("fetch", event => {
    const request = event.request;
    if (request.method !== "GET" || request.headers.has("authorization") || request.headers.has("range")) return;
    const url = new URL(request.url);
    if (url.origin !== self.location.origin || url.search) return;
    if (url.pathname === "/" && request.mode === "navigate") {
        // 首页始终取最新版本。断网只返回说明，不重放配对或上传请求。
        event.respondWith(fetch(request).catch(() => new Response(
            '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
            '<title>万事屋 · 离线</title><style>body{background:#f8f6f0;color:#283845;font:16px system-ui;text-align:center;padding:18vh 20px}' +
            'a{display:inline-block;background:#345e88;color:white;padding:12px 28px;border-radius:14px;text-decoration:none}</style>' +
            '<h1>万事屋</h1><p>暂时连不上快传服务，请检查网络后重试。</p><a href="/">重新连接</a></html>',
            { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
        )));
    } else if (/^\/assets\/[\w-]+\.(js|css|png)$/.test(url.pathname)) {
        event.respondWith(asset(request));
    }
});
