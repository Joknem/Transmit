import crypto from "node:crypto";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type {
    DroppedFolderSummary,
    InspectDroppedPathsRequest,
    InspectDroppedPathsResponse,
    PickedFilePayload,
} from "./ipc.js";

export const MAX_DROPPED_FILES = 20_000;

class DroppedFileLimitError extends Error {}

function getFolderName(folderPath: string) {
    return (
        path.basename(folderPath) ||
        path.parse(folderPath).name ||
        "folder"
    );
}

function createUniqueFolderName(
    folderName: string,
    usedNames: Set<string>,
) {
    let candidate = folderName;
    let suffix = 2;

    while (usedNames.has(candidate.toLocaleLowerCase())) {
        candidate = `${folderName} (${suffix})`;
        suffix += 1;
    }

    usedNames.add(candidate.toLocaleLowerCase());
    return candidate;
}

function toRemoteRelativePath(...segments: string[]) {
    return segments
        .map((segment) =>
            process.platform === "win32"
                ? segment.replaceAll("\\", "/")
                : segment,
        )
        .join("/");
}

export async function inspectDroppedPaths(
    request: InspectDroppedPathsRequest,
): Promise<InspectDroppedPathsResponse> {
    const directFiles: PickedFilePayload[] = [];
    const folderFiles: PickedFilePayload[] = [];
    const folders: DroppedFolderSummary[] = [];
    const seenRootPaths = new Set<string>();
    const seenFilePaths = new Set<string>();
    const usedFolderNames = new Set(
        (request.reservedFolderNames ?? []).map((name) =>
            name.toLocaleLowerCase(),
        ),
    );
    let skippedCount = 0;
    let acceptedFileCount = 0;

    const reserveFile = () => {
        if (acceptedFileCount >= MAX_DROPPED_FILES) {
            throw new DroppedFileLimitError(
                `文件数量超过 ${MAX_DROPPED_FILES.toLocaleString()} 个，请缩小拖入范围后重试。`,
            );
        }
        acceptedFileCount += 1;
    };

    try {
        for (const inputPath of request.paths) {
            const absolutePath = path.resolve(inputPath);
            const normalizedRootPath =
                process.platform === "win32"
                    ? absolutePath.toLocaleLowerCase()
                    : absolutePath;
            if (seenRootPaths.has(normalizedRootPath)) {
                continue;
            }
            seenRootPaths.add(normalizedRootPath);

            let rootStat;
            try {
                rootStat = await fs.lstat(absolutePath);
            } catch {
                skippedCount += 1;
                continue;
            }

            if (rootStat.isSymbolicLink()) {
                skippedCount += 1;
                continue;
            }

            if (rootStat.isFile()) {
                if (seenFilePaths.has(normalizedRootPath)) {
                    continue;
                }
                try {
                    await fs.access(absolutePath, fsConstants.R_OK);
                } catch {
                    skippedCount += 1;
                    continue;
                }
                reserveFile();
                seenFilePaths.add(normalizedRootPath);
                directFiles.push({
                    id: crypto.randomUUID(),
                    name: path.basename(absolutePath),
                    size: rootStat.size,
                    path: absolutePath,
                    modifiedAt: rootStat.mtime.toISOString(),
                });
                continue;
            }

            if (!rootStat.isDirectory()) {
                skippedCount += 1;
                continue;
            }

            const folderId = crypto.randomUUID();
            const folderName = getFolderName(absolutePath);
            const remoteFolderName = createUniqueFolderName(
                folderName,
                usedFolderNames,
            );
            const filesForFolder: PickedFilePayload[] = [];
            const pendingDirectories = [
                { absolutePath, relativePath: "" },
            ];

            while (pendingDirectories.length > 0) {
                const currentDirectory = pendingDirectories.pop();
                if (!currentDirectory) {
                    break;
                }

                let entries;
                try {
                    const directoryStat = await fs.lstat(
                        currentDirectory.absolutePath,
                    );
                    if (
                        directoryStat.isSymbolicLink() ||
                        !directoryStat.isDirectory()
                    ) {
                        skippedCount += 1;
                        continue;
                    }
                    entries = await fs.readdir(currentDirectory.absolutePath, {
                        withFileTypes: true,
                    });
                } catch {
                    skippedCount += 1;
                    continue;
                }

                entries.sort((left, right) =>
                    left.name.localeCompare(right.name),
                );

                for (const entry of entries) {
                    const entryPath = path.join(
                        currentDirectory.absolutePath,
                        entry.name,
                    );
                    const relativePath = path.join(
                        currentDirectory.relativePath,
                        entry.name,
                    );

                    if (entry.isSymbolicLink()) {
                        skippedCount += 1;
                        continue;
                    }

                    if (entry.isDirectory()) {
                        pendingDirectories.push({
                            absolutePath: entryPath,
                            relativePath,
                        });
                        continue;
                    }

                    if (!entry.isFile()) {
                        skippedCount += 1;
                        continue;
                    }

                    const normalizedFilePath =
                        process.platform === "win32"
                            ? entryPath.toLocaleLowerCase()
                            : entryPath;
                    if (seenFilePaths.has(normalizedFilePath)) {
                        continue;
                    }

                    try {
                        const stat = await fs.lstat(entryPath);
                        if (!stat.isFile() || stat.isSymbolicLink()) {
                            skippedCount += 1;
                            continue;
                        }
                        await fs.access(entryPath, fsConstants.R_OK);
                        reserveFile();
                        seenFilePaths.add(normalizedFilePath);
                        filesForFolder.push({
                            id: crypto.randomUUID(),
                            name: entry.name,
                            size: stat.size,
                            path: entryPath,
                            modifiedAt: stat.mtime.toISOString(),
                            relativePath: toRemoteRelativePath(
                                remoteFolderName,
                                relativePath,
                            ),
                            folderGroupId: folderId,
                            folderName: remoteFolderName,
                        });
                    } catch (error) {
                        if (error instanceof DroppedFileLimitError) {
                            throw error;
                        }
                        skippedCount += 1;
                    }
                }
            }

            folderFiles.push(...filesForFolder);
            folders.push({
                id: folderId,
                name: remoteFolderName,
                path: absolutePath,
                fileCount: filesForFolder.length,
                totalSize: filesForFolder.reduce(
                    (total, file) => total + file.size,
                    0,
                ),
            });
        }
    } catch (error) {
        if (error instanceof DroppedFileLimitError) {
            return {
                ok: false,
                directFiles: [],
                folderFiles: [],
                folders: [],
                skippedCount,
                message: error.message,
            };
        }
        throw error;
    }

    return {
        ok: true,
        directFiles,
        folderFiles,
        folders,
        skippedCount,
    };
}
