import path from "node:path";
import { createReadStream, existsSync, unlinkSync } from "node:fs";
import yazl from "yazl";
import { digest, token } from "./store.mjs";

export const outPath = (root, id) => path.join(root, id + ".out");

function fail(statusCode, message = "文件不可用或已过期") {
    throw Object.assign(new Error(message), { statusCode });
}

export function cleanupOutbox({ now, root, rows, run, active }) {
    for (const f of rows("SELECT id,expires FROM outbox WHERE expires<=? OR phase='received'", now)) {
        if (active.has(f.id)) continue;
        try {
            const file = outPath(root, f.id);
            if (existsSync(file)) unlinkSync(file);
            if (f.expires <= now) run("DELETE FROM outbox WHERE id=?", f.id);
        } catch { /* 下次清理重试 */ }
    }
}

function archive(root, files) {
    const zip = new yazl.ZipFile();
    const used = new Set();
    let current;
    zip.on("error", error => zip.outputStream.destroy(error));
    zip.outputStream.on("close", () => current?.destroy());
    for (const f of files) {
        const { name, ext } = path.parse(f.name);
        let entry = f.name;
        for (let i = 1; used.has(entry.normalize().toLowerCase()); i++) entry = name + " (" + i + ")" + ext;
        used.add(entry.normalize().toLowerCase());
        zip.addReadStreamLazy(entry, { compress: false, size: f.size }, cb => {
            if (zip.outputStream.destroyed) return cb(new Error("下载中止"));
            current = createReadStream(outPath(root, f.id));
            current.on("error", error => zip.outputStream.destroy(error));
            cb(null, current);
        });
    }
    zip.end();
    return zip.outputStream;
}

export function registerPhoneInbox({ app, phone, desktop, get, run, root, cleanup, ping, active }) {
    // 浏览器原生下载不能添加 Authorization。短期票据仅可领取本次选择的文件。
    const tickets = new Map();
    function resolve(phoneId, ids) {
        if (!Array.isArray(ids) || !ids.length || ids.length > 100 || new Set(ids).size !== ids.length) fail(400);
        return ids.map(id => {
            if (typeof id !== "string") fail(400);
            const f = get("SELECT * FROM outbox WHERE id=? AND phone=? AND phase='ready' AND expires>?", id, phoneId, Date.now());
            if (!f) fail(404);
            return f;
        });
    }
    app.post("/api/send/discard/:id", async req => {
        const d = desktop(req);
        if (active.has(req.params.id)) fail(409);
        run("UPDATE outbox SET expires=0 WHERE desktop=? AND id=? AND phase='uploading'", d.id, req.params.id);
        cleanup();
        return { ok: true };
    });
    app.get("/api/inbox/preview/:id", async (req, reply) => {
        const [file] = resolve(phone(req).id, [req.params.id]);
        if (file.size > 25 * 1024 ** 2 || !/\.(png|jpe?g|webp|gif|avif)$/i.test(file.name)) fail(400);
        return reply.type("application/octet-stream").header("Content-Length", file.size)
            .send(createReadStream(outPath(root, file.id)));
    });
    app.post("/api/inbox/ticket", async req => {
        const p = phone(req);
        const ids = req.body?.ids;
        resolve(p.id, ids);
        for (const [key, grant] of tickets) if (grant.until <= Date.now()) tickets.delete(key);
        if (tickets.size >= 500) fail(429);
        const ticket = token();
        tickets.set(digest(ticket), { phone: p.id, ids, until: Date.now() + 60000 });
        return { ticket };
    });
    app.get("/api/inbox/save/:ticket", async (req, reply) => {
        const key = digest(req.params.ticket);
        const grant = tickets.get(key);
        if (!grant || grant.until <= Date.now()) fail(404);
        if (req.method !== "HEAD") tickets.delete(key);
        const files = resolve(grant.phone, grant.ids);
        const single = files.length === 1;
        const name = single ? files[0].name : "Transmit-" + files.length + ".zip";
        const encoded = encodeURIComponent(name).replace(/['()*]/g, c => "%" + c.charCodeAt(0).toString(16));
        reply.header("Content-Disposition", "attachment; filename*=UTF-8''" + encoded);
        reply.header("Referrer-Policy", "no-referrer");
        if (single) return reply.type("application/octet-stream").header("Content-Length", files[0].size)
            .send(createReadStream(outPath(root, files[0].id)));
        return reply.type("application/zip").send(archive(root, files));
    });
    app.post("/api/inbox/claim", async req => {
        const p = phone(req);
        const files = resolve(p.id, req.body?.ids);
        const expires = Date.now() + 86400000;
        run("BEGIN IMMEDIATE");
        try {
            for (const f of files) {
                run("UPDATE outbox SET phase='received', expires=? WHERE id=?", expires, f.id);
            }
            run("COMMIT");
        } catch (error) {
            run("ROLLBACK");
            throw error;
        }
        cleanup();
        ping(p.desktop);
        return { ok: true };
    });
}
