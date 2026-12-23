import type { UpdateAction, UpdateState } from "./ipc.js";
import { newer, stableVersion, VerificationError, type Release, type Target } from "./update-manifest.js";

type Preferences = { automatic: boolean; skipped?: string };
export type UpdatePackage = { verify: () => Promise<void>; install: () => Promise<void> };
type Options = {
    current: string;
    target?: Target;
    preferences: unknown;
    save: (preferences: Preferences) => void;
    notify: (state: UpdateState) => void;
    fetchRelease: () => Promise<Release>;
    download: (release: Release, target: Target, progress: (value: number) => void) => Promise<UpdatePackage>;
    busy: () => boolean;
};

export function updateAction(value: unknown): value is UpdateAction {
    return typeof value === "string" &&
        ["status", "check", "download", "install", "skip", "enable", "disable"].includes(value);
}

export class UpdateController {
    private state: UpdateState;
    private skipped?: string;
    private release?: Release;
    private downloaded?: UpdatePackage;

    constructor(private readonly ops: Options) {
        const prefs = ops.preferences as Partial<Preferences> | null;
        this.skipped = stableVersion(prefs?.skipped) ? prefs.skipped : undefined;
        this.state = {
            current: ops.current,
            platform: !ops.target ? "unsupported" : ops.target === "win32-x64" ? "windows" : "mac",
            automatic: prefs?.automatic !== false,
            phase: "idle",
        };
    }

    private set(change: Partial<UpdateState>) {
        this.state = { ...this.state, message: undefined, ...change };
        this.ops.notify(this.state);
        return this.state;
    }

    private async check(manual: boolean) {
        const previous = this.state;
        if (!this.ops.target || (!manual && !previous.automatic) ||
            ["checking", "downloading", "ready", "installing"].includes(previous.phase)) return previous;
        this.set({ phase: "checking" });
        try {
            const release = await this.ops.fetchRelease();
            this.release = undefined;
            const available = newer(release.version, previous.current);
            if (!available || (!manual && this.skipped === release.version)) {
                return this.set({ phase: available ? "idle" : "latest", version: undefined,
                    percent: undefined, notes: undefined, bytes: undefined });
            }
            this.release = release;
            return this.set({
                phase: "available", version: release.version, notes: release.notes,
                bytes: release.assets[this.ops.target].size, percent: 0,
            });
        } catch (error) {
            if (!manual && previous.phase === "available") return this.set({ phase: "available" });
            return this.set({ phase: "error", message: error instanceof VerificationError
                ? "更新清单未通过验证" : "无法检查更新，请稍后重试" });
        }
    }

    automaticCheck() {
        return this.check(false);
    }

    async run(action: UpdateAction): Promise<UpdateState> {
        const { phase, automatic, platform } = this.state;
        if (action === "status" || platform === "unsupported") return this.state;
        if (action === "check") return this.check(true);
        if (action === "enable" || action === "disable" || action === "skip") {
            if (action === "skip" && phase !== "available") return this.state;
            const next = action === "skip" ? automatic : action === "enable";
            const skipped = action === "skip" ? this.release?.version : this.skipped;
            try {
                this.ops.save({ automatic: next, skipped });
            } catch {
                return this.set({ message: "无法保存更新偏好" });
            }
            this.skipped = skipped;
            if (action === "skip") {
                this.release = undefined;
                return this.set({ phase: "idle", version: undefined, notes: undefined, bytes: undefined, percent: undefined });
            }
            return this.set({ automatic: next });
        }

        if (action === "download" && phase === "available" && this.release && this.ops.target) {
            this.set({ phase: "downloading", percent: 0 });
            try {
                const downloaded = await this.ops.download(this.release, this.ops.target, value => {
                    const percent = Math.max(0, Math.min(99, Math.floor(value)));
                    if (Number.isFinite(percent) && percent !== this.state.percent && this.state.phase === "downloading") {
                        this.set({ percent });
                    }
                });
                await downloaded.verify();
                this.downloaded = downloaded;
                return this.set({ phase: "ready", percent: 100 });
            } catch (error) {
                return this.set({ phase: "available", percent: 0, message: error instanceof VerificationError
                    ? "安装包校验失败，已阻止安装" : "下载失败，请重试" });
            }
        }
        if (action === "install" && phase === "ready" && this.downloaded) {
            this.set({ phase: "installing" });
            try {
                await this.downloaded.verify();
            } catch {
                this.downloaded = undefined;
                return this.set({ phase: "available", percent: 0, message: "安装包已更改或丢失，请重新下载" });
            }
            // Recheck after hashing the file. The installer must start shutdown synchronously.
            if (this.ops.busy()) return this.set({ phase: "ready", message: "有传输正在进行，请完成后再更新" });
            try {
                await this.downloaded.install();
                if (platform === "mac") return this.set({ phase: "ready", message: "退出万事屋，将 Transmit 拖入「应用程序」并替换" });
            } catch {
                return this.set({ phase: "ready", message: "无法打开安装包，请重试" });
            }
        }
        return this.state;
    }
}
