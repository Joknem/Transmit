// Run only in the release job. Do not install dependencies or execute build artifacts here.
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";

const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const directory = process.argv[2];
if (!directory || process.env.GITHUB_REF_NAME !== "v" + version ||
    !/^(0|[1-9]\d{0,7})(\.(0|[1-9]\d{0,7})){2}$/.test(version)) throw Error("Expected stable tag v" + version);
const notes = (await readFile(new URL("../release-notes.md", import.meta.url), "utf8")).trim();
if (!notes.startsWith("## " + version + "\n") || notes.length > 4000) throw Error("Update release-notes.md for " + version);
const assets = {};
for (const target of ["win32-x64", "darwin-arm64", "darwin-x64"]) {
    const name = target === "win32-x64" ? "Transmit-Setup-" + version + "-x64.exe" :
        "Transmit-" + version + "-" + target.split("-")[1] + ".dmg";
    const full = path.join(directory, name);
    const size = (await stat(full)).size;
    if (!size || size > 1024 ** 3) throw Error("Invalid file size: " + name);
    const hash = createHash("sha512");
    for await (const chunk of createReadStream(full)) hash.update(chunk);
    assets[target] = { name, size, sha512: hash.digest("base64") };
}
const key = createPrivateKey({
    key: Buffer.from(process.env.TRANSMIT_UPDATE_SIGNING_KEY || "", "base64"), format: "der", type: "pkcs8",
});
const source = await readFile(new URL("../electron/release-key.ts", import.meta.url), "utf8");
const pub = createPublicKey({ key: Buffer.from(source.match(/releasePublicKey = "([^"]+)"/)[1], "base64"), format: "der", type: "spki" });
const payload = JSON.stringify({ app: "dev.joknem.transmit", schema: 1, version, notes: notes.slice(notes.indexOf("\n")).trim(), assets });
const signature = sign(null, Buffer.from(payload), key);
if (!verify(null, Buffer.from(payload), pub, signature)) throw Error("Signing key does not match installed clients");
await writeFile(path.join(directory, "transmit-update.json"), JSON.stringify({ payload, signature: signature.toString("base64") }));
