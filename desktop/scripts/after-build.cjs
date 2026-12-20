const { execFileSync } = require("node:child_process");
const path = require("node:path");

// Only update this machine's shortcut after electron-builder has finished all targets.
module.exports = function afterAllArtifactBuild({ outDir, platformToTargets, artifactPaths }) {
    if (process.platform !== "win32") return;
    const windows = [...platformToTargets].find(([platform]) => platform.nodeName === "win32");
    if (!windows) return;
    const targets = windows[1];
    const portable = targets.has("portable");
    // The Windows packager skips target creation for --dir.
    if (!portable && targets.size !== 0) return;
    const { version } = require("../package.json");
    const root = path.resolve(__dirname, "../out");
    if (![root, path.join(root, version)].includes(path.resolve(outDir))) {
        console.warn("Custom output directory: leaving desktop shortcuts and previous builds unchanged.");
        return;
    }
    if (portable) {
        const expected = path.join(outDir, `Transmit ${version}.exe`);
        if (!artifactPaths.some((file) => path.resolve(file) === expected)) {
            throw new Error("No new portable executable was produced.");
        }
    }
    execFileSync("powershell.exe", [
        "-NoProfile", "-NonInteractive", "-File", path.join(__dirname, "update-windows-build.ps1"),
        "-OutputDirectory", outDir, "-Mode", portable ? "portable" : "unpacked",
    ], { stdio: "inherit", windowsHide: true });
};
