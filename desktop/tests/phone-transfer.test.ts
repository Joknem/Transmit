import fs from "node:fs/promises";
import path from "node:path";
import os, { type NetworkInterfaceInfo } from "node:os";
import { request } from "node:http";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PhoneReceiver, phoneNetworks, qrLifetime } from "../electron/phone-transfer";
import type { PhoneState, TransferHistoryItem } from "../electron/ipc";
import { listTransferHistory, recordDirectHistory } from "../electron/transfer-history";

const data = vi.hoisted(() => ({ root: "" }));
vi.mock("electron", () => ({ app: { getPath: () => data.root } }));

const network: NetworkInterfaceInfo = {
    family: "IPv4", internal: false, address: "127.0.0.1", cidr: "127.0.0.1/8", mac: "", netmask: "255.0.0.0",
};
let receiver: PhoneReceiver;
let state: PhoneState;
let origin: string;
let qr: string;
let token: string;
const save = vi.fn(async (item: TransferHistoryItem) => { await recordDirectHistory([item]); });
const events: PhoneState[] = [];
const auth = (key: string) => ({ Authorization: "Bearer " + key });

beforeEach(async () => {
    data.root = await fs.mkdtemp(path.join(os.tmpdir(), "transmit-phone-"));
    const assets = path.join(data.root, "assets");
    await fs.mkdir(assets);
    await fs.writeFile(path.join(assets, "index.html"), "手机快传");
    events.length = 0;
    save.mockClear();
    state = { folder: path.join(data.root, "inbox"), phase: "stopped", networks: [], completed: 0 };
    receiver = new PhoneReceiver({ assets, network, state, save, track: (fn) => fn(),
        notify: (event) => events.push(structuredClone(event)) });
    await receiver.start();
    const url = new URL(state.url!);
    origin = url.origin;
    qr = url.hash.slice(1);
});

afterEach(async () => {
    vi.useRealTimers();
    await receiver.stop();
    await fs.rm(data.root, { recursive: true, force: true, maxRetries: 3 });
});

async function pair(approve = true) {
    const response = await fetch(origin + "/pair", {
        method: "POST", headers: { ...auth(qr), "User-Agent": "iPhone" },
    });
    expect(response.status).toBe(200);
    const result = await response.json();
    token = result.token;
    expect(result.code).toMatch(/^\d{6}$/);
    expect(state.client?.code).toBe(result.code);
    if (approve) await receiver.decide(result.code, true);
    return result.code as string;
}

function upload(name: string, body: string | Buffer = "abc", key = token) {
    return fetch(origin + "/upload", {
        method: "POST", body: new Blob([new Uint8Array(Buffer.from(body))]),
        headers: { ...auth(key), "X-File-Name": encodeURIComponent(name) },
    });
}

it("只列出私有 IPv4，优先使用无线网络", () => {
    const list = phoneNetworks({
        loopback: [network],
        vmware: [{ ...network, address: "172.16.0.2" }],
        public: [{ ...network, address: "203.0.113.10" }],
        WLAN: [{ ...network, address: "192.168.1.9" }],
    });
    expect(list.map((item) => item.name)).toEqual(["WLAN", "vmware"]);
});

it("二维码仅用一次，未确认、错误确认码、跨源请求无法上传", async () => {
    expect(await (await fetch(origin)).text()).toBe("手机快传");
    expect((await fetch(origin + "/pair", { method: "POST" })).status).toBe(403);
    const code = await pair(false);
    expect((await fetch(origin + "/pair", { method: "POST", headers: auth(qr) })).status).toBe(403);
    expect((await upload("照片.jpg")).status).toBe(403);
    await receiver.decide("not-a-code", true);
    expect(state.phase).toBe("pending");
    expect((await upload("照片.jpg")).status).toBe(403);
    await receiver.decide(code, true);
    expect((await fetch(origin + "/status", { headers: { ...auth(token), Origin: "http://other.local" } })).status).toBe(403);
    expect((await upload("照片.jpg", "abc", qr)).status).toBe(403);
    expect((await fetch(origin + "/history.json", { headers: auth(token) })).status).toBe(404);
    expect(await fs.readdir(state.folder)).toEqual([]);
});

it("模拟手机传图，保留同名文件、进度和可定位的接收历史", async () => {
    await pair();
    const image = await fs.readFile(path.join(process.cwd(), "resources/icons/icon.png"));
    const name = "图 片.png";
    await fs.writeFile(path.join(state.folder, name), "old");
    const response = await upload(name, image);
    expect(await response.json()).toEqual({ name: "图 片 (1).png" });
    expect(await fs.readFile(path.join(state.folder, name), "utf8")).toBe("old");
    const file = path.join(state.folder, "图 片 (1).png");
    expect(image.equals(await fs.readFile(file))).toBe(true);
    expect(events.some((event) => event.progress?.bytes)).toBe(true);
    expect(state.completed).toBe(1);
    expect(await listTransferHistory()).toMatchObject([{
        direction: "receive", targetName: "iPhone（手机快传）", localFile: file, totalBytes: image.length,
    }]);
    expect((await upload("空文件.txt", "")).status).toBe(200);
    expect((await listTransferHistory()).length).toBe(2);
});

it("无效文件名不会写盘，历史保存失败也不会让手机重发已保存的文件", async () => {
    await pair();
    for (const name of ["../escape", "a/b", "a\\b", "NUL.txt", "name:stream", ".hidden", "trailing."]) {
        expect((await upload(name)).status).toBe(400);
    }
    expect(await fs.readdir(state.folder)).toEqual([]);
    save.mockRejectedValueOnce(new Error("无法写入"));
    expect((await upload("test.txt")).status).toBe(200);
    expect(state.error).toContain("已保存");
    expect(await fs.readdir(state.folder)).toEqual(["test.txt"]);
});

it("拒绝配对会关闭端口", async () => {
    const code = await pair(false);
    await receiver.decide(code, false);
    await expect(fetch(origin)).rejects.toThrow();
    expect(state.phase).toBe("stopped");
});

it("过期二维码不能配对", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + qrLifetime + 500);
    expect((await fetch(origin + "/pair", { method: "POST", headers: auth(qr) })).status).toBe(410);
});

it("断开传输会回收临时文件，不写入完成记录", async () => {
    await pair();
    const req = request(origin + "/upload", {
        method: "POST", headers: { ...auth(token), "Content-Length": "100000", "X-File-Name": "sample.bin" },
    });
    req.on("error", () => undefined);
    req.write("start");
    await vi.waitFor(() => expect(state.progress?.bytes).toBe(5));
    expect((await upload("other.txt")).status).toBe(409);
    await receiver.stop();
    req.destroy();
    expect(await fs.readdir(state.folder)).toEqual([]);
    expect(save).not.toHaveBeenCalled();
    await expect(fetch(origin)).rejects.toThrow();
});
