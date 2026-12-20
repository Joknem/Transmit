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
    const pending = (await api(desk, "/api/desk")).json().phones[0];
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
