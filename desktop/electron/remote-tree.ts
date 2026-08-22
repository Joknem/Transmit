import path from "node:path";
import type {
    DownloadDirectoryPayload,
    RemoteDirectoryEntry,
    RemoteDownloadFolderSummary,
    TransferFilePayload,
} from "./ipc.js";

export const MAX_REMOTE_DOWNLOAD_FILES = 20_000;

export class RemoteDownloadLimitError extends Error {}

export class RemoteDownloadRootError extends Error {}

export type ExpandRemoteDownloadOptions = {
    roots: RemoteDirectoryEntry[];
    readDirectory: (remotePath: string) => Promise<RemoteDirectoryEntry[]>;
    createId: () => string;
    maxFiles?: number;
};

export type ExpandedRemoteDownload = {
    files: TransferFilePayload[];
    directories: DownloadDirectoryPayload[];
    folders: RemoteDownloadFolderSummary[];
    skippedPaths: string[];
};

function isSafeRemoteName(name: string) {
    return (
        name.length > 0 &&
        name !== "." &&
        name !== ".." &&
        !name.includes("/") &&
        !name.includes("\\") &&
        !name.includes("\0")
    );
}

function normalizeRootPath(remotePath: string) {
    if (
        !remotePath ||
        !path.posix.isAbsolute(remotePath) ||
        remotePath.includes("\0")
    ) {
        throw new RemoteDownloadRootError("远端路径无效");
    }

    return path.posix.normalize(remotePath);
}

function isNestedBelow(candidatePath: string, directoryPath: string) {
    return candidatePath.startsWith(
        directoryPath.endsWith("/") ? directoryPath : `${directoryPath}/`,
    );
}

function removeOverlappingRoots(roots: RemoteDirectoryEntry[]) {
    const uniqueRoots = new Map<string, RemoteDirectoryEntry>();

    roots.forEach((root) => {
        const normalizedPath = normalizeRootPath(root.path);
        if (!uniqueRoots.has(normalizedPath)) {
            uniqueRoots.set(normalizedPath, {
                ...root,
                path: normalizedPath,
            });
        }
    });

    const normalizedRoots = [...uniqueRoots.values()];
    const selectedDirectories = normalizedRoots.filter(
        (root) => root.type === "directory",
    );

    return normalizedRoots.filter(
        (root) =>
            !selectedDirectories.some(
                (directory) =>
                    directory.path !== root.path &&
                    isNestedBelow(root.path, directory.path),
            ),
    );
}

export async function expandRemoteDownloadRoots({
    roots,
    readDirectory,
    createId,
    maxFiles = MAX_REMOTE_DOWNLOAD_FILES,
}: ExpandRemoteDownloadOptions): Promise<ExpandedRemoteDownload> {
    const files: TransferFilePayload[] = [];
    const directories: DownloadDirectoryPayload[] = [];
    const folders: RemoteDownloadFolderSummary[] = [];
    const skippedPaths = new Set<string>();
    const seenFiles = new Set<string>();
    const visitedDirectories = new Set<string>();

    const reserveFile = () => {
        if (files.length >= maxFiles) {
            throw new RemoteDownloadLimitError(
                `文件数量超过 ${maxFiles.toLocaleString()} 个，请缩小选择范围后重试。`,
            );
        }
    };

    const normalizedRoots = removeOverlappingRoots(roots);

    for (const root of normalizedRoots) {
        if (root.type === "file") {
            if (!seenFiles.has(root.path)) {
                reserveFile();
                seenFiles.add(root.path);
                files.push({
                    id: createId(),
                    name: root.name,
                    size: root.size,
                    path: root.path,
                    modifiedAt: root.modifiedAt,
                });
            }
            continue;
        }

        const folderGroupId = createId();
        const rawFolderName =
            root.name || path.posix.basename(root.path) || "未命名文件夹";
        const folderName = isSafeRemoteName(rawFolderName)
            ? rawFolderName
            : rawFolderName.replaceAll(/[\\/\u0000]/g, "_") ||
              "未命名文件夹";
        const rootDirectory: DownloadDirectoryPayload = {
            relativePath: folderName,
            folderGroupId,
            folderName,
        };
        const folderFiles: TransferFilePayload[] = [];
        directories.push(rootDirectory);

        const walkDirectory = async (
            remoteDirectory: string,
            relativeDirectory: string,
            isRoot: boolean,
        ): Promise<void> => {
            if (visitedDirectories.has(remoteDirectory)) {
                return;
            }
            visitedDirectories.add(remoteDirectory);

            let children: RemoteDirectoryEntry[];
            try {
                children = await readDirectory(remoteDirectory);
            } catch (error) {
                if (isRoot) {
                    throw new RemoteDownloadRootError(
                        `无法读取远端文件夹“${folderName}”：${
                            error instanceof Error ? error.message : "未知错误"
                        }`,
                    );
                }
                skippedPaths.add(remoteDirectory);
                return;
            }

            for (const child of children) {
                if (!isSafeRemoteName(child.name)) {
                    skippedPaths.add(child.path);
                    continue;
                }

                const childPath = path.posix.join(
                    remoteDirectory,
                    child.name,
                );
                const childRelativePath = path.posix.join(
                    relativeDirectory,
                    child.name,
                );

                if (child.type === "directory") {
                    directories.push({
                        relativePath: childRelativePath,
                        folderGroupId,
                        folderName,
                    });
                    await walkDirectory(
                        childPath,
                        childRelativePath,
                        false,
                    );
                    continue;
                }

                if (seenFiles.has(childPath)) {
                    continue;
                }

                reserveFile();
                seenFiles.add(childPath);
                const file: TransferFilePayload = {
                    id: createId(),
                    name: child.name,
                    size: child.size,
                    path: childPath,
                    modifiedAt: child.modifiedAt,
                    relativePath: childRelativePath,
                    folderGroupId,
                    folderName,
                };
                files.push(file);
                folderFiles.push(file);
            }
        };

        await walkDirectory(root.path, folderName, true);
        folders.push({
            id: folderGroupId,
            name: folderName,
            path: root.path,
            fileCount: folderFiles.length,
            totalSize: folderFiles.reduce(
                (total, file) => total + file.size,
                0,
            ),
        });
    }

    return {
        files,
        directories,
        folders,
        skippedPaths: [...skippedPaths],
    };
}
