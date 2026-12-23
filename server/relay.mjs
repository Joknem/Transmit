import { registerPhoneInbox, cleanupOutbox, outPath } from "./phone-inbox.mjs";
import Fastify from "fastify";
import rateLimit from "@fastify/rate-limit";
import { WebSocketServer } from "ws";
import { createHash, randomInt, randomUUID } from "node:crypto";
import { createReadStream, existsSync, statSync, unlinkSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { openStore, digest, token } from "./store.mjs";

const day = 86400000;
const chunk = 4 * 1024 ** 2;
function fail(statusCode, message = "请求无效") {
    throw Object.assign(new Error(message), { statusCode });
}
function credential(req) {
    const value = req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    if (!value) fail(401, "请重新绑定");
    return digest(value);
}

export async function createRelay({ root, site, origin, quota = 10 * 1024 ** 3 }) {
    if (!origin || new URL(origin).protocol !== "https:") throw new Error("需要 HTTPS 地址");
    const db = openStore(root);
    const get = (sql, ...args) => db.prepare(sql).get(...args);
    const rows = (sql, ...args) => db.prepare(sql).all(...args);
    const run = (sql, ...args) => db.prepare(sql).run(...args);
    const desktop = req => get("SELECT * FROM desktops WHERE auth=?", credential(req)) || fail(401, "电脑未注册");
    function phone(req, pending = false) {
        const p = get("SELECT * FROM phones WHERE auth=?", credential(req));
        if (!p || (p.code && (!pending || p.expires <= Date.now()))) fail(401, "请重新扫码");
        return p;
    }
    const filePath = id => path.join(root, id + ".blob");
    const active = new Set();
    const online = new Map();
    const ping = id => {
        const ws = online.get(id);
        if (ws?.readyState === 1) ws.send("sync");
    };
    function cleanup() {
        const now = Date.now();
        cleanupOutbox({ now, root, rows, run, active });
        run("DELETE FROM invites WHERE expires <= ?", now);
        run("DELETE FROM phones WHERE expires <= ?", now);
        for (const f of rows("SELECT id,expires FROM files WHERE expires<=? OR phase='received'", now)) {
            if (active.has(f.id)) continue;
            try {
                if (existsSync(filePath(f.id))) unlinkSync(filePath(f.id));
                if (f.expires <= now) run("DELETE FROM files WHERE id=?", f.id);
            } catch { /* 由下一轮清理重试。 */ }
        }
    }
    cleanup();
    const app = Fastify({ bodyLimit: chunk, requestTimeout: 120000, logger: false });
    await app.register(rateLimit, {
        max: 600, timeWindow: 60000, keyGenerator: req => req.headers["x-real-ip"] || req.ip,
    });
    app.setErrorHandler((error, req, reply) => {
        const status = error.statusCode >= 400 && error.statusCode < 500 ? error.statusCode : 500;
        reply.code(status).send({ error: status === 500 ? "服务暂时不可用" :
            status === 429 ? "请求过于频繁，请稍后重试" : error.message });
    });
    app.addHook("onRequest", async (req, reply) => {
        reply.headers({
            "cache-control": "no-store", "x-content-type-options": "nosniff",
            "referrer-policy": "same-origin",
            "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'",
        });
        if (req.headers.origin && req.headers.origin !== origin) fail(403);
    });
    app.addContentTypeParser("application/octet-stream", { parseAs: "buffer" }, (_req, body, done) => done(null, body));
    app.get("/", async (_req, reply) => {
        const html = await fs.readFile(path.join(site, "index.html"), "utf8");
        // 手机网页也由局域网临时端口提供，只有固定的 HTTPS 站点可安装。
        return reply.type("text/html; charset=utf-8")
            .send(html.replace("</head>", '<link rel="manifest" href="/manifest.webmanifest">\n</head>'));
    });
    for (const [name, mime] of [
        ["manifest.webmanifest", "application/manifest+json"],
        ["sw.js", "text/javascript; charset=utf-8"],
    ]) {
        app.get("/" + name, async (_req, reply) => {
            const file = path.join(site, name);
            if (!existsSync(file)) fail(404);
            return reply.type(mime).send(createReadStream(file));
        });
    }
    app.get("/assets/:name", async (req, reply) => {
        const { name } = req.params;
        if (!/^[\w-]+\.(css|js|png)$/.test(name)) fail(404);
        const mime = { ".js": "text/javascript", ".css": "text/css", ".png": "image/png" };
        const asset = path.join(site, "assets", name);
        if (!existsSync(asset)) fail(404);
        return reply.header("cache-control", "public, max-age=31536000, immutable")
            .type(mime[path.extname(name)]).send(createReadStream(asset));
    });
    app.get("/api/health", async () => ({ ok: true }));

    // 邀请码只由服务器本地命令生成，API 永远不接受匿名注册。
    app.post("/api/register", async req => {
        const auth = credential(req);
        const { code, name } = req.body ?? {};
        if (get("SELECT id FROM desktops WHERE auth=?", auth)) return { ok: true };
        if (typeof code !== "string" || typeof name !== "string" || !name.trim() || name.length > 80) fail(400);
        if (!run("DELETE FROM invites WHERE key=? AND expires>?", digest(code), Date.now()).changes)
            fail(403, "电脑邀请码无效或已过期");
        run("INSERT INTO desktops (id, name, auth) VALUES(?,?,?)", randomUUID(), name.trim(), auth);
        return { ok: true };
    });
    app.post("/api/invite", async req => {
        const d = desktop(req);
        const qr = token();
        const expires = Date.now() + 300000;
        run("DELETE FROM phones WHERE desktop=? AND code IS NOT NULL", d.id);
        run("UPDATE desktops SET qr=?,expires=? WHERE id=?", digest(qr), expires, d.id);
        return { qr, expires };
    });
    app.post("/api/cancel", async req => {
        const d = desktop(req);
        run("UPDATE desktops SET qr=NULL WHERE id=?", d.id);
        run("DELETE FROM phones WHERE desktop=? AND code IS NOT NULL", d.id);
        return { ok: true };
    });
    app.post("/pair", async req => {
        const d = get("SELECT * FROM desktops WHERE qr=? AND expires>?", credential(req), Date.now());
        if (!d) fail(403, "二维码已使用或过期");
        const code = String(randomInt(100000, 1000000));
        const key = token();
        const name = /iPhone/i.test(req.headers["user-agent"]) ? "iPhone" :
            /Android/i.test(req.headers["user-agent"]) ? "Android" : "移动设备";
        const id = randomUUID();
        run("UPDATE desktops SET qr=NULL WHERE id=?", d.id);
        run("INSERT INTO phones VALUES(?,?,?,?,?,?)", id, d.id, name, digest(key), code, d.expires);
        ping(d.id);
        return { code, token: key, desktop: d.id, name: d.name };
    });
    app.post("/api/phone/:id", async req => {
        const d = desktop(req);
        const p = get("SELECT * FROM phones WHERE desktop=? AND id=?", d.id, req.params.id);
        if (!p) fail(404);
        if (req.body?.action === "approve") {
            if (!p.code || p.code !== req.body.code || p.expires <= Date.now()) fail(403);
            run("UPDATE phones SET code=NULL,expires=NULL WHERE id=?", p.id);
        } else if (req.body?.action === "remove") {
            run("DELETE FROM phones WHERE id=?", p.id);
            run("UPDATE outbox SET expires=0 WHERE phone=? AND phase!='received'", p.id);
            run("UPDATE files SET expires=0 WHERE phone=? AND phase='uploading'", p.id);
            cleanup();
        } else fail(400);
        return { ok: true };
    });
    app.get("/status", async req => {
        const p = phone(req, true);
        const d = get("SELECT name FROM desktops WHERE id=?", p.desktop);
        return {
            phase: p.code ? "pending" : "connected", code: p.code, name: d.name,
            phoneLabel: p.name + " · " + p.id.slice(0, 4).toUpperCase(),
            desktop: p.desktop, online: online.has(p.desktop),
            inbox: p.code ? [] : rows("SELECT id,name,size,created,expires,sha FROM outbox WHERE phone=? AND phase='ready' AND expires>? ORDER BY created DESC LIMIT 100", p.id, Date.now()),
            recent: p.code ? [] : rows("SELECT name,phase FROM files WHERE phone=? AND phase!='uploading' AND expires>? ORDER BY created DESC LIMIT 5", p.id, Date.now()),
        };
    });
    app.get("/api/desk", async req => {
        const d = desktop(req);
        return {
            name: d.name,
            delivered: rows("SELECT id FROM outbox WHERE desktop=? AND phase='received' ORDER BY expires DESC LIMIT 500", d.id).map(row => row.id),
            phones: rows("SELECT id,name,code,expires FROM phones WHERE desktop=? AND (expires IS NULL OR expires>?)", d.id, Date.now()),
            files: rows("SELECT id,name,size,sha,sender,phone,created FROM files WHERE desktop=? AND phase='ready' AND expires>? ORDER BY created LIMIT 50", d.id, Date.now()),
        };
    });

    registerPhoneInbox({ app, phone, desktop, get, run, root, cleanup, ping, active });
    // 路由决定传输方向，两侧共用分片逻辑与配额，凭据不能互换。
    for (const outgoing of [false, true]) {
        const table = outgoing ? "outbox" : "files";
        const prefix = outgoing ? "/api/send" : "/api";
        const blob = outgoing ? id => outPath(root, id) : filePath;
        const owner = outgoing ? "desktop" : "phone";
        const account = outgoing ? desktop : phone;
        app.post(prefix + "/begin", async req => {
            const actor = account(req);
            if (outgoing && typeof req.body?.phone !== "string") fail(400);
            const p = outgoing
                ? get("SELECT * FROM phones WHERE id=? AND desktop=? AND code IS NULL", req.body?.phone ?? "", actor.id)
                : actor;
            if (!p) fail(403, "手机已解绑");
            const { id, name, size } = req.body ?? {};
            if (typeof id !== "string" || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) ||
                typeof name !== "string" || !name || name.trim() !== name || Buffer.byteLength(name) > 230 ||
                /[\\/:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]|^\.|\.$|^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(name))
                fail(400, "文件名无效或过长");
            if (!Number.isSafeInteger(size) || size < 0 || size > 2 * 1024 ** 3) fail(413, "单文件上限 2 GB");
            const prior = get("SELECT * FROM " + table + " WHERE id=?", id);
            if (prior) {
                if (prior.desktop !== p.desktop || prior.phone !== p.id || prior.name !== name || prior.size !== size || prior.expires <= Date.now()) fail(409);
                if (active.has(id)) fail(409, "文件正在处理中");
                return { offset: prior.phase === "uploading" ? statSync(blob(id)).size : size, phase: prior.phase };
            }
            const usage = get("SELECT coalesce(sum(size),0) used,count(*) n FROM (SELECT size FROM files WHERE phase!='received' UNION ALL SELECT size FROM outbox WHERE phase!='received')");
            if (usage.used + size > quota || usage.n >= 5000) fail(409, "暂存空间不足，请先领取待收文件");
            if (outgoing) run("INSERT INTO outbox VALUES(?,?,?,?,?,'uploading',NULL,?,?)", id, p.desktop, p.id, name, size, Date.now(), Date.now() + day);
            else run("INSERT INTO files VALUES(?,?,?,?,?,?,'uploading',NULL,?,?)", id, p.desktop, p.id, p.name, name, size, Date.now(), Date.now() + day);
            active.add(id);
            try {
                await fs.writeFile(blob(id), "", { flag: "wx", mode: 0o600 });
            } catch (error) {
                run("DELETE FROM " + table + " WHERE id=?", id);
                throw error;
            } finally { active.delete(id); }
            return { offset: 0, phase: "uploading" };
        });
        function pending(req) {
            const actor = account(req);
            const f = get("SELECT * FROM " + table + " WHERE " + owner + "=? AND id=? AND expires>?", actor.id, req.params.id, Date.now());
            if (!f || f.phase !== "uploading" || active.has(f.id)) fail(409, "请稍后重试");
            return f;
        }
        app.put(prefix + "/part/:id/:offset", async req => {
            const f = pending(req);
            const at = Number(req.params.offset);
            const dest = blob(f.id);
            if (!Buffer.isBuffer(req.body) || !req.body.length || at !== statSync(dest).size || at + req.body.length > f.size)
                fail(409, "进度不一致，请重试");
            active.add(f.id);
            try {
                await fs.appendFile(dest, req.body);
                return { offset: at + req.body.length };
            } finally { active.delete(f.id); }
        });
        app.post(prefix + "/finish/:id", async req => {
            const f = pending(req);
            if (statSync(blob(f.id)).size !== f.size) fail(409, "文件未传完");
            active.add(f.id);
            try {
                const hash = createHash("sha256");
                for await (const part of createReadStream(blob(f.id))) hash.update(part);
                const sha = hash.digest("hex");
                if (outgoing && sha !== req.body?.sha) fail(409, "文件校验失败");
                if (!run("UPDATE " + table + " SET phase='ready', sha=?, expires=? WHERE id=? AND expires>?",
                    sha, Date.now() + day, f.id, Date.now()).changes) fail(409);
                ping(f.desktop);
                return { ok: true };
            } finally { active.delete(f.id); }
        });
    }
    app.get("/api/file/:id", async (req, reply) => {
        const d = desktop(req);
        const f = get("SELECT * FROM files WHERE id=? AND desktop=? AND phase='ready' AND expires>?", req.params.id, d.id, Date.now());
        if (!f) fail(404);
        const offset = Number(req.headers["x-offset"] ?? 0);
        if (!Number.isSafeInteger(offset) || offset < 0 || offset > f.size) fail(400);
        return reply.type("application/octet-stream").header("Content-Length", f.size - offset)
            .send(createReadStream(filePath(f.id), { start: offset }));
    });
    app.post("/api/ack/:id", async req => {
        const d = desktop(req);
        const f = get("SELECT * FROM files WHERE id=? AND desktop=?", req.params.id, d.id);
        if (!f || !f.sha || f.sha !== req.body?.sha) fail(409);
        run("UPDATE files SET phase='received', expires=? WHERE id=?", Date.now() + day, f.id);
        cleanup();
        return { ok: true };
    });

    const sockets = new WebSocketServer({ noServer: true, maxPayload: 128 });
    app.server.on("upgrade", (req, socket, head) => {
        try {
            if (req.url !== "/events" || req.headers.origin) return socket.destroy();
            const d = desktop(req);
            sockets.handleUpgrade(req, socket, head, ws => {
                online.get(d.id)?.terminate();
                online.set(d.id, ws);
                ws.on("error", () => ws.terminate());
                ws.on("close", () => { if (online.get(d.id) === ws) online.delete(d.id); });
                ws.on("pong", () => { ws.lastPong = Date.now(); });
                ws.lastPong = Date.now();
                ping(d.id);
            });
        } catch { socket.destroy(); }
    });
    const timer = setInterval(() => {
        cleanup();
        for (const ws of online.values()) {
            if (Date.now() - ws.lastPong > 90000) ws.terminate();
            else ws.ping();
        }
    }, 30000);
    app.addHook("preClose", async () => {
        clearInterval(timer);
        for (const ws of online.values()) ws.terminate();
    });
    app.addHook("onClose", async () => { db.close(); });
    return app;
}
