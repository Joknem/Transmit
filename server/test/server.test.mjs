import { afterEach, beforeEach, test } from "node:test";
import { strict as assert } from "node:assert";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import WebSocket from "ws";
import { createRelay } from "../relay.mjs";
import { openStore, token, invite, digest } from "../store.mjs";

let root, db, relay, desk, phone;
const origin = "https://example.invalid";
const open = () => createRelay({ root, site: root, origin, quota: 30 });
function api(key, url, payload, headers = {}) {
    return relay.inject({
        method: Buffer.isBuffer(payload) ? "PUT" : payload === undefined ? "GET" : "POST",
        url, payload, headers: {
            authorization: "Bearer " + key, ...headers,
            ...(Buffer.isBuffer(payload) ? { "content-type": "application/octet-stream" } : {}),
        },
    });
}
async function bind() {
    const qr = (await api(desk, "/api/invite", {})).json().qr;
    const result = (await relay.inject({
        method: "POST", url: "/pair", headers: { authorization: "Bearer " + qr, origin },
    })).json();
    assert.equal((await api(qr, "/pair", {})).statusCode, 403);
    phone = result.token;
    const pending = (await api(desk, "/api/desk")).json().phones.find(p => p.code);
    assert.equal(pending.code, result.code);
    return pending;
}
async function approve() {
    const p = await bind();
    assert.equal((await api(desk, "/api/phone/" + p.id, { action: "approve", code: p.code })).statusCode, 200);
    return p;
}
beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "transmit-relay-"));
    db = openStore(root);
    relay = await open();
    desk = token();
    const code = invite(db);
    assert.equal((await api(desk, "/api/register", { code, name: "PC" })).statusCode, 200);
    assert.equal((await api(token(), "/api/register", { code, name: "other" })).statusCode, 403);
});
afterEach(async () => {
    await relay.close();
    db.close();
    await fs.rm(root, { recursive: true, maxRetries: 3 });
});
test("HTTPS homepage exposes the manifest and root worker without enabling arbitrary files", async () => {
    await fs.writeFile(path.join(root, "index.html"), "<html><head></head></html>");
    await fs.writeFile(path.join(root, "manifest.webmanifest"), '{"start_url":"/"}');
    await fs.writeFile(path.join(root, "sw.js"), "/* worker */");
    const home = await relay.inject({ url: "/" });
    assert.match(home.body, /rel="manifest" href="\/manifest.webmanifest"/);
    assert.match(home.headers["content-security-policy"], /manifest-src 'self'/);
    assert.match(home.headers["content-security-policy"], /worker-src 'self'/);
    for (const [url, mime] of [
        ["/manifest.webmanifest", "application/manifest+json"],
        ["/sw.js", "text/javascript"],
    ]) {
        const response = await relay.inject({ url });
        assert.equal(response.statusCode, 200);
        assert.equal(response.headers["content-type"].split(";")[0], mime);
        assert.equal(response.headers["cache-control"], "no-store");
    }
    assert.equal((await relay.inject({ url: "/transmit.db" })).statusCode, 404);
});
test("only static assets are cacheable", async () => {
    await fs.mkdir(path.join(root, "assets"));
    await fs.writeFile(path.join(root, "assets", "icon-123.png"), "icon");
    const image = await relay.inject({ url: "/assets/icon-123.png" });
    assert.equal(image.statusCode, 200);
    assert.match(image.headers["cache-control"], /immutable/);
    assert.equal((await api(desk, "/api/desk")).headers["cache-control"], "no-store");
});
test("approval requires desktop authorization and exact code, revocation blocks uploads", async () => {
    const p = await bind();
    assert.equal((await api(phone, "/api/desk")).statusCode, 401);
    assert.equal((await api(phone, "/api/begin", {})).statusCode, 401);
    assert.equal((await api(desk, "/api/phone/" + p.id, { action: "approve", code: "0" })).statusCode, 403);
    assert.equal((await api(phone, "/status")).json().phase, "pending");
    await api(desk, "/api/phone/" + p.id, { action: "approve", code: p.code });
    assert.equal((await api(phone, "/status")).json().phase, "connected");
    await api(desk, "/api/phone/" + p.id, { action: "remove" });
    assert.equal((await api(phone, "/status")).statusCode, 401);
});
test("offline upload resumes across restart, delivery and acknowledgement belong to the intended desktop", async () => {
    await approve();
    const id = randomUUID();
    const input = { id, name: "原图.png", size: 6 };
    assert.equal((await api(phone, "/api/begin", input)).json().offset, 0);
    assert.equal((await api(phone, "/api/part/" + id + "/0", Buffer.from("abc"))).json().offset, 3);
    assert.equal((await api(phone, "/api/finish/" + id, {})).statusCode, 409);
    await relay.close();
    relay = await open();
    assert.equal((await api(phone, "/api/begin", input)).json().offset, 3);
    await api(phone, "/api/part/" + id + "/3", Buffer.from("def"));
    assert.equal((await api(phone, "/api/finish/" + id, {})).statusCode, 200);
    const other = token();
    await api(other, "/api/register", { name: "Mac", code: invite(db) });
    assert.equal((await api(other, "/api/file/" + id)).statusCode, 404);
    assert.equal((await api(phone, "/api/file/" + id)).statusCode, 401);
    assert.equal((await api(desk, "/api/file/" + id, undefined, { "x-offset": "3" })).body, "def");
    const file = (await api(desk, "/api/desk")).json().files[0];
    assert.equal(file.sha, digest("abcdef"));
    assert.equal((await api(desk, "/api/ack/" + id, { sha: "wrong" })).statusCode, 409);
    assert.equal((await api(desk, "/api/ack/" + id, { sha: file.sha })).statusCode, 200);
    await assert.rejects(fs.stat(path.join(root, id + ".blob")));
    assert.equal((await api(phone, "/status")).json().recent[0].phase, "received");
    assert.equal((await api(phone, "/api/begin", input)).json().phase, "received");
});
test("enforces quotas, expiry, name and origin checks", async () => {
    await approve();
    const id = randomUUID();
    const item = { id, name: "a.zip", size: 30 };
    assert.equal((await api(phone, "/api/begin", { ...item, name: "../bad" })).statusCode, 400);
    assert.equal((await api(phone, "/api/begin", item, { origin: "https://other.invalid" })).statusCode, 403);
    await api(phone, "/api/begin", item);
    assert.equal((await api(phone, "/api/begin", { ...item, id: randomUUID() })).statusCode, 409);
    db.prepare("UPDATE files SET expires=1").run();
    await relay.close();
    relay = await open();
    await assert.rejects(fs.stat(path.join(root, id + ".blob")));
    assert.equal((await api(phone, "/api/begin", item)).statusCode, 200);
});
async function outgoing(target, name = "原图.png", data = "pixel") {
    const id = randomUUID();
    const details = { id, phone: target.id, name, size: Buffer.byteLength(data) };
    assert.equal((await api(desk, "/api/send/begin", details)).statusCode, 200);
    if (data) assert.equal((await api(desk, "/api/send/part/" + id + "/0", Buffer.from(data))).statusCode, 200);
    assert.equal((await api(desk, "/api/send/finish/" + id, { sha: digest(data) })).statusCode, 200);
    return id;
}
test("only an approved recipient can preview, download and explicitly acknowledge", async () => {
    const p = await approve();
    const recipient = phone;
    const id = await outgoing(p);
    assert.equal((await api(desk, "/api/desk")).json().files.length, 0);
    assert.equal((await api(recipient, "/status")).json().inbox[0].id, id);
    assert.equal((await api(recipient, "/api/inbox/preview/" + id)).body, "pixel");
    assert.equal((await api(desk, "/api/file/" + id)).statusCode, 404);
    await approve();
    assert.equal((await api(phone, "/status")).json().inbox.length, 0);
    assert.equal((await api(phone, "/api/inbox/preview/" + id)).statusCode, 404);
    assert.equal((await api(phone, "/api/inbox/ticket", { ids: [id] })).statusCode, 404);
    assert.equal((await api(phone, "/api/inbox/claim", { ids: [id] })).statusCode, 404);
    const { ticket } = (await api(recipient, "/api/inbox/ticket", { ids: [id] })).json();
    const url = "/api/inbox/save/" + ticket;
    const result = await relay.inject({ url });
    assert.equal(result.body, "pixel");
    assert.match(result.headers["content-disposition"], /attachment/);
    assert.equal((await relay.inject({ url })).statusCode, 404);
    assert.equal((await api(desk, "/api/desk")).json().delivered.length, 0);
    assert.equal((await api(recipient, "/api/inbox/claim", { ids: [id] })).statusCode, 200);
    assert.deepEqual((await api(desk, "/api/desk")).json().delivered, [id]);
    await assert.rejects(fs.stat(path.join(root, id + ".out")));
    await relay.close();
    relay = await open();
    assert.equal((await api(recipient, "/status")).json().inbox.length, 0);
    assert.deepEqual((await api(desk, "/api/desk")).json().delivered, [id]);
});
test("batch ZIP disambiguates duplicate names, revocation invalidates tickets", async () => {
    const p = await approve();
    const ids = [await outgoing(p, "a.txt", "hello"), await outgoing(p, "a.txt", "")];
    const ticket = async () => (await api(phone, "/api/inbox/ticket", { ids })).json().ticket;
    const result = await relay.inject({ url: "/api/inbox/save/" + await ticket() });
    assert.equal(result.statusCode, 200);
    assert.equal(result.headers["content-type"], "application/zip");
    assert.equal(result.body.slice(0, 2), "PK");
    assert.ok(result.body.includes("a (1).txt"));
    assert.ok(result.body.includes("hello"));
    const next = await ticket();
    await api(desk, "/api/phone/" + p.id, { action: "remove" });
    assert.equal((await relay.inject({ url: "/api/inbox/save/" + next })).statusCode, 404);
    assert.equal((await api(desk, "/api/send/begin", { id: randomUUID(), phone: p.id, name: "a", size: 0 })).statusCode, 403);
    await assert.rejects(fs.stat(path.join(root, ids[0] + ".out")));
});
test("outgoing files require desktop ownership, share quota and verify SHA-256 before visibility", async () => {
    const p = await bind();
    const id = randomUUID();
    const info = { id, phone: p.id, name: "a.png", size: 3 };
    assert.equal((await api(desk, "/api/send/begin", info)).statusCode, 403);
    await api(desk, "/api/phone/" + p.id, { action: "approve", code: p.code });
    const other = token();
    await api(other, "/api/register", { name: "Other", code: invite(db) });
    assert.equal((await api(other, "/api/send/begin", info)).statusCode, 403);
    assert.equal((await api(phone, "/api/send/begin", info)).statusCode, 401);
    assert.equal((await api(desk, "/api/send/begin", info)).statusCode, 200);
    assert.equal((await api(phone, "/api/begin", { id: randomUUID(), name: "b", size: 30 })).statusCode, 409);
    const part = "/api/send/part/" + id + "/0";
    assert.equal((await api(other, part, Buffer.from("123"))).statusCode, 409);
    await api(desk, part, Buffer.from("123"));
    assert.equal((await api(desk, "/api/send/begin", info)).json().offset, 3);
    assert.equal((await api(desk, "/api/send/finish/" + id, { sha: digest("bad") })).statusCode, 409);
    assert.deepEqual((await api(phone, "/status")).json().inbox, []);
    await api(desk, "/api/send/discard/" + id, {});
    await assert.rejects(fs.stat(path.join(root, id + ".out")));
    const expired = await outgoing(p);
    db.prepare("UPDATE outbox SET expires=0").run();
    assert.deepEqual((await api(phone, "/status")).json().inbox, []);
    assert.equal((await api(phone, "/api/inbox/ticket", { ids: [expired] })).statusCode, 404);
});
test("live desktop receives pairing signal over authenticated websocket", async () => {
    const url = await relay.listen({ host: "127.0.0.1", port: 0 });
    const socket = new WebSocket(url.replace("http:", "ws:") + "/events", { headers: { authorization: "Bearer " + desk } });
    await once(socket, "message");
    const message = once(socket, "message");
    await bind();
    assert.equal(String((await message)[0]), "sync");
    assert.equal((await api(phone, "/status")).json().online, true);
    socket.terminate();
});
