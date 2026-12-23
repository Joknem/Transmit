import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CloudUploads } from "../electron/cloud-upload";
import { listTransferHistory, recordTransferHistory, syncPhoneReceipts } from "../electron/transfer-history";
import { relayStatus } from "../src/transfer-home";
import type { TransferProgressEvent } from "../electron/ipc";

const data = vi.hoisted(() => ({ root: "" }));
vi.mock("electron", () => ({ app: { getPath: () => data.root } }));

beforeEach(async () => { data.root = await fs.mkdtemp(path.join(os.tmpdir(), "transmit-out-")); });
afterEach(async () => {
    vi.unstubAllGlobals();
    await fs.rm(data.root, { recursive: true, force: true });
});

async function prepare() {
    const uploads = new CloudUploads();
    const id = randomUUID();
    const file = path.join(data.root, "test.png");
    await fs.writeFile(file, "abcdefgh");
    const stat = await fs.stat(file);
    uploads.remember([{ id, name: "截图.png", size: stat.size, modifiedAt: stat.mtime.toISOString(), path: file }]);
    const progress = vi.fn((_event: TransferProgressEvent) => {});
    const options = {
        origin: "https://192.0.2.1", auth: "example", phone: { id: randomUUID(), name: "Phone" },
        progress, save: recordTransferHistory,
    };
    return { uploads, id, file, options };
}

it("only accepts picked files and rejects modified sources", async () => {
    const { uploads, id, file, options } = await prepare();
    const request = vi.fn(async () => Response.json({ ok: true }));
    vi.stubGlobal("fetch", request);
    expect((await uploads.start(["not-picked"], options)).ok).toBe(false);
    expect((await uploads.start([id, id], options)).ok).toBe(false);
    expect(request).not.toHaveBeenCalled();
    await fs.writeFile(file, "changed");
    expect((await uploads.start([id], options)).ok).toBe(false);
    expect((await listTransferHistory())[0].status).toBe("failed");
});

it("resumes from a checkpoint, hashes the whole file, and persists explicit phone receipts", async () => {
    const { uploads, id, options } = await prepare();
    let body = "";
    let sha = "";
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        if (url.endsWith("/begin")) return Response.json({ offset: 3, phase: "uploading" });
        if (url.endsWith("/part/" + id + "/3")) {
            body = Buffer.from(init.body as Uint8Array).toString();
            return Response.json({ offset: 8 });
        }
        sha = JSON.parse(String(init.body)).sha;
        return Response.json({ ok: true });
    });
    const result = await uploads.start([id], options);
    expect(result.ok).toBe(true);
    expect(body).toBe("defgh");
    expect(sha).toBe(createHash("sha256").update("abcdefgh").digest("hex"));
    expect(relayStatus((await listTransferHistory())[0], [])).toBe("等待领取");
    expect(await syncPhoneReceipts([randomUUID()])).toBe(false);
    expect(await syncPhoneReceipts([id])).toBe(true);
    expect(await syncPhoneReceipts([id])).toBe(false);
    expect(relayStatus((await listTransferHistory())[0], [])).toBe("已领取");
});

it("pauses and cancels without publishing to a phone", async () => {
    const { uploads, id, options } = await prepare();
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
        urls.push(url);
        return Response.json({ offset: 0, phase: "uploading" });
    });
    const result = uploads.start([id], options);
    expect(uploads.control(id, "pause")?.ok).toBe(true);
    await vi.waitFor(() => expect(urls.length).toBe(1));
    expect(uploads.control(id, "cancel")?.ok).toBe(true);
    expect((await result).ok).toBe(false);
    expect(urls.some(url => url.includes("/finish/"))).toBe(false);
    expect((await listTransferHistory())[0].status).toBe("canceled");
});
