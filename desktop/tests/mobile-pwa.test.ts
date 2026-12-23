import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

const root = new URL("../src/mobile/public/", import.meta.url);
const origin = "https://example.invalid";

function worker() {
    const handlers = new Map();
    const self = {
        location: { origin },
        addEventListener: (type: string, handler: unknown) => handlers.set(type, handler),
    };
    const fetch = vi.fn(async () => new Response("resource", { headers: { "cache-control": "public, immutable" } }));
    const cache = { put: vi.fn(), match: vi.fn(), keys: async () => [] };
    const caches = { open: vi.fn(async () => cache) };
    runInNewContext(readFileSync(new URL("sw.js", root), "utf8"), { self, URL, Response, fetch, caches });
    function request(path: string, options: RequestInit = {}, navigate = false) {
        const input = new Request(new URL(path, origin), options);
        if (navigate) Object.defineProperty(input, "mode", { value: "navigate" });
        let response: Promise<Response> | undefined;
        handlers.get("fetch")({ request: input, respondWith: (result: Promise<Response>) => { response = result; } });
        return response;
    }
    return { request, fetch, cache, caches };
}

it("launches at the clean origin and includes both Android icon sizes", () => {
    const manifest = JSON.parse(readFileSync(new URL("manifest.webmanifest", root), "utf8"));
    expect(manifest).toMatchObject({ display: "standalone", scope: "/", id: "/", start_url: "/", short_name: "万事屋" });
    for (const size of [192, 512]) {
        const icon = manifest.icons.find((item: { sizes: string }) => item.sizes === size + "x" + size);
        const png = readFileSync(new URL(icon.src.slice(1), root));
        expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([size, size]);
    }
});

it("never handles phone credentials, transfers, tickets or cross-origin resources", () => {
    const { request, fetch, caches } = worker();
    for (const url of ["/pair", "/status", "/api/inbox/save/ticket", "/api/file/id", "/assets/a.js?t=1",
        "https://other.invalid/assets/foo.js"]) expect(request(url)).toBeUndefined();
    expect(request("/assets/a.png", { headers: { authorization: "Bearer sample" } })).toBeUndefined();
    expect(request("/api/part/id/0", { method: "PUT" })).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
    expect(caches.open).not.toHaveBeenCalled();
});

it("refreshes the homepage on launch, gives offline guidance, and caches only immutable assets", async () => {
    const { request, fetch, cache } = worker();
    await request("/", {}, true);
    fetch.mockRejectedValueOnce(new Error("offline"));
    const offline = await request("/", {}, true);
    expect(await offline?.text()).toContain("重新连接");
    fetch.mockResolvedValueOnce(new Response("uncached", { headers: { "cache-control": "no-store" } }));
    await request("/assets/test.js");
    expect(cache.put).not.toHaveBeenCalled();
    await request("/assets/test.png");
    expect(cache.put).toHaveBeenCalledOnce();
});
