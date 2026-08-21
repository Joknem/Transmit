import { describe, expect, it, vi } from "vitest";
import type { RemoteDirectoryEntry } from "../electron/ipc";
import {
    expandRemoteDownloadRoots,
    RemoteDownloadLimitError,
} from "../electron/remote-tree";

function directory(name: string, remotePath: string): RemoteDirectoryEntry {
    return {
        name,
        path: remotePath,
        type: "directory",
        size: 0,
    };
}

function file(
    name: string,
    remotePath: string,
    size: number,
): RemoteDirectoryEntry {
    return {
        name,
        path: remotePath,
        type: "file",
        size,
    };
}

function createSequentialId() {
    let value = 0;
    return () => `id-${++value}`;
}

describe("expandRemoteDownloadRoots", () => {
    it("recursively expands files and preserves empty directories", async () => {
        const entries = new Map<string, RemoteDirectoryEntry[]>([
            [
                "/home/user/project",
                [
                    file("README.md", "/home/user/project/README.md", 12),
                    directory("empty", "/home/user/project/empty"),
                    directory("src", "/home/user/project/src"),
                ],
            ],
            ["/home/user/project/empty", []],
            [
                "/home/user/project/src",
                [file("index.ts", "/home/user/project/src/index.ts", 8)],
            ],
        ]);

        const result = await expandRemoteDownloadRoots({
            roots: [directory("project", "/home/user/project")],
            readDirectory: async (remotePath) => entries.get(remotePath) ?? [],
            createId: createSequentialId(),
        });

        expect(result.files).toMatchObject([
            {
                id: "id-2",
                name: "README.md",
                path: "/home/user/project/README.md",
                relativePath: "project/README.md",
                folderGroupId: "id-1",
                folderName: "project",
            },
            {
                id: "id-3",
                name: "index.ts",
                path: "/home/user/project/src/index.ts",
                relativePath: "project/src/index.ts",
                folderGroupId: "id-1",
                folderName: "project",
            },
        ]);
        expect(result.directories.map((entry) => entry.relativePath)).toEqual([
            "project",
            "project/empty",
            "project/src",
        ]);
        expect(result.folders).toEqual([
            {
                id: "id-1",
                name: "project",
                path: "/home/user/project",
                fileCount: 2,
                totalSize: 20,
            },
        ]);
        expect(result.skippedPaths).toEqual([]);
    });

    it("rejects a recursive selection that exceeds the configured limit", async () => {
        const children = [
            file("a.txt", "/data/a.txt", 1),
            file("b.txt", "/data/b.txt", 1),
            file("c.txt", "/data/c.txt", 1),
        ];

        await expect(
            expandRemoteDownloadRoots({
                roots: [directory("data", "/data")],
                readDirectory: async () => children,
                createId: createSequentialId(),
                maxFiles: 2,
            }),
        ).rejects.toBeInstanceOf(RemoteDownloadLimitError);
    });

    it("removes duplicate and nested roots before walking the tree", async () => {
        const readDirectory = vi.fn(async (remotePath: string) => {
            if (remotePath === "/data/docs") {
                return [
                    file("readme.md", "/data/docs/readme.md", 5),
                    directory("sub", "/data/docs/sub"),
                ];
            }
            if (remotePath === "/data/docs/sub") {
                return [file("note.txt", "/data/docs/sub/note.txt", 7)];
            }
            return [];
        });

        const result = await expandRemoteDownloadRoots({
            roots: [
                directory("docs", "/data/docs"),
                directory("docs", "/data/docs/"),
                file("readme.md", "/data/docs/readme.md", 5),
                directory("sub", "/data/docs/sub"),
            ],
            readDirectory,
            createId: createSequentialId(),
        });

        expect(readDirectory.mock.calls.map(([remotePath]) => remotePath)).toEqual([
            "/data/docs",
            "/data/docs/sub",
        ]);
        expect(result.files.map((entry) => entry.path)).toEqual([
            "/data/docs/readme.md",
            "/data/docs/sub/note.txt",
        ]);
        expect(result.folders).toHaveLength(1);
    });
});
