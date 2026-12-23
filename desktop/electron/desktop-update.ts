import { app, BrowserWindow, ipcMain, net, shell } from "electron";
import { readFileSync, writeFileSync } from "node:fs";
import { mkdir, open, rename, rm } from "node:fs/promises";
import path from "node:path";
import type { ProviderRuntimeOptions } from "electron-updater/out/providers/Provider.js";
import type { UpdateInfo } from "builder-util-runtime";
import { UpdateController, updateAction, type UpdatePackage } from "./update-controller.js";
import {
    assetUrl, manifestUrl, targetFor, verifyDownload, verifyManifest, VerificationError,
    type Release, type Target,
} from "./update-manifest.js";

const interval = 12 * 60 * 60 * 1000;

async function getRelease() {
    const response = await net.fetch(manifestUrl, {
        cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(20000),
    });
    if (!response.ok || !response.body) throw new Error("无法读取更新清单");
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response.body) {
        size += chunk.length;
        if (size > 65536) throw new VerificationError();
        chunks.push(Buffer.from(chunk));
    }
    return verifyManifest(Buffer.concat(chunks).toString("utf8"));
}

type Progress = (percent: number) => void;

async function downloadMac(release: Release, target: Target, progress: Progress): Promise<UpdatePackage> {
    const asset = release.assets[target];
    const folder = path.join(app.getPath("userData"), "update-cache");
    await mkdir(folder, { recursive: true });
    const file = path.join(folder, asset.name);
    const temp = file + ".part";
    const response = await net.fetch(assetUrl(release.version, target), {
        credentials: "omit", signal: AbortSignal.timeout(30 * 60 * 1000),
    });
    if (!response.ok || !response.body) throw new Error("无法下载安装包");
    await rm(temp, { force: true });
    try {
        const output = await open(temp, "wx", 0o600);
        try {
            let received = 0;
            for await (const chunk of response.body) {
                received += chunk.length;
                if (received > asset.size) throw new VerificationError();
                await output.writeFile(chunk);
                progress(100 * received / asset.size);
            }
        } finally {
            await output.close();
        }
        await verifyDownload(temp, asset);
        await rename(temp, file);
    } finally {
        await rm(temp, { force: true });
    }
    return {
        verify: () => verifyDownload(file, asset),
        install: async () => {
            const message = await shell.openPath(file);
            if (message) throw new Error(message);
        },
    };
}

async function downloadWindows(release: Release, progress: Progress, beforeInstall: () => Promise<void>): Promise<UpdatePackage> {
    // Use only the pinned, signed manifest. Never fetch a second, unsigned latest.yml.
    const { default: updater } = await import("electron-updater");
    const asset = release.assets["win32-x64"];
    const url = new URL(assetUrl(release.version, "win32-x64"));
    const info = { url: asset.name, sha512: asset.sha512, size: asset.size };
    class SignedProvider extends updater.Provider<UpdateInfo> {
        constructor(_options: unknown, _app: unknown, runtime: ProviderRuntimeOptions) {
            super(runtime);
        }
        async getLatestVersion() {
            return {
                version: release.version, files: [info], path: asset.name,
                sha512: asset.sha512, releaseNotes: release.notes, releaseDate: "",
            };
        }
        resolveFiles() { return [{ url, info }]; }
    }
    const installer = new updater.NsisUpdater({ provider: "custom", updateProvider: SignedProvider });
    installer.autoDownload = false;
    installer.autoInstallOnAppQuit = false;
    installer.allowDowngrade = false;
    installer.disableDifferentialDownload = true;
    installer.disableWebInstaller = true;
    installer.on("download-progress", value => progress(value.percent));
    if (!(await installer.checkForUpdates())?.isUpdateAvailable) throw new VerificationError();
    const [file] = await installer.downloadUpdate();
    if (!file || path.basename(file) !== asset.name) throw new VerificationError();
    return {
        verify: () => verifyDownload(file, asset),
        install: async () => {
            await beforeInstall();
            installer.quitAndInstall(true, true);
        },
    };
}

export function registerUpdates(busy: () => boolean, beforeInstall: () => Promise<void>) {
    const config = path.join(app.getPath("userData"), "updates.json");
    let preferences: unknown;
    try { preferences = JSON.parse(readFileSync(config, "utf8")); } catch { /* First run. */ }
    const arch = process.platform === "darwin" && app.runningUnderARM64Translation ? "arm64" : process.arch;
    const controller = new UpdateController({
        current: app.getVersion(), target: app.isPackaged ? targetFor(process.platform, arch) : undefined,
        preferences, busy, fetchRelease: getRelease,
        save: prefs => writeFileSync(config, JSON.stringify(prefs), { mode: 0o600 }),
        notify: state => {
            for (const win of BrowserWindow.getAllWindows()) {
                if (!win.webContents.isDestroyed()) win.webContents.send("updates:state", state);
            }
        },
        download: (release, target, progress) => target === "win32-x64"
            ? downloadWindows(release, progress, beforeInstall) : downloadMac(release, target, progress),
    });
    ipcMain.handle("updates:action", (event, action: unknown) => {
        if (!BrowserWindow.fromWebContents(event.sender) || event.senderFrame !== event.sender.mainFrame ||
            !updateAction(action)) throw new Error("无效更新请求");
        return controller.run(action);
    });
    if (app.isPackaged) {
        const check = () => void controller.automaticCheck();
        const startup = setTimeout(check, 8000);
        const timer = setInterval(check, interval);
        app.once("will-quit", () => {
            clearTimeout(startup);
            clearInterval(timer);
        });
    }
}
