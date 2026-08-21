import path from "node:path";
import { describe, expect, it } from "vitest";
import {
    assertPathWithinBase,
    parseTransferRelativePath,
    sanitizeLocalPathSegment,
} from "../electron/transfer-paths";

describe("parseTransferRelativePath", () => {
    it("accepts canonical relative paths", () => {
        expect(parseTransferRelativePath("folder/file.txt")).toEqual([
            "folder",
            "file.txt",
        ]);
        expect(
            parseTransferRelativePath("项目资料/论文/中文 文件.pdf"),
        ).toEqual(["项目资料", "论文", "中文 文件.pdf"]);
    });

    it.each([
        "",
        "/etc/passwd",
        "C:/Windows/file.txt",
        "C:\\Windows\\file.txt",
        "../secret.txt",
        "folder/../secret.txt",
        "folder/./file.txt",
        "folder//file.txt",
        "..\\secret.txt",
        "\\\\server\\share\\file.txt",
        "folder/zero\0byte.txt",
    ])("rejects an unsafe path: %s", (relativePath) => {
        expect(() => parseTransferRelativePath(relativePath)).toThrow();
    });
});

describe("sanitizeLocalPathSegment", () => {
    it.each([
        ["CON", "_CON"],
        ["con.txt", "_con.txt"],
        ["NUL.log", "_NUL.log"],
        ["COM1", "_COM1"],
        ["lpt9.txt", "_lpt9.txt"],
    ])("prefixes the Windows reserved name %s", (input, expected) => {
        expect(sanitizeLocalPathSegment(input)).toBe(expected);
    });

    it("cleans invalid characters and trailing dots or spaces", () => {
        expect(sanitizeLocalPathSegment('report<>:"/\\|?*.txt. ')).toBe(
            "report_________.txt",
        );
        expect(sanitizeLocalPathSegment("conifer.txt")).toBe("conifer.txt");
    });
});

describe("assertPathWithinBase", () => {
    const basePath = path.resolve("test-data", "downloads");

    it("accepts the base path and descendants", () => {
        expect(() => assertPathWithinBase(basePath, basePath)).not.toThrow();
        expect(() =>
            assertPathWithinBase(
                basePath,
                path.join(basePath, "folder", "file.txt"),
            ),
        ).not.toThrow();
    });

    it("rejects parent traversal and sibling paths with the same prefix", () => {
        expect(() =>
            assertPathWithinBase(
                basePath,
                path.resolve(basePath, "..", "secret.txt"),
            ),
        ).toThrow();
        expect(() =>
            assertPathWithinBase(basePath, `${basePath}-other`),
        ).toThrow();
    });
});
