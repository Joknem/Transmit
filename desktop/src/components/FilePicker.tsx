import type { PickedFile } from "../types";
import {
    ChevronDown, FilePlus2, Folder, FolderPlus, LoaderCircle, Monitor,
    Plus, Trash2, UploadCloud, X,
    File as FileIcon,
    FileArchive,
    FileText,
    Image,
    Music,
    Video,
} from "lucide-react";
import { useRef, type DragEvent } from "react";
import sadaharu from "../assets/yorozuya/sadaharu.png";
import type { FilePickerLocation } from "../../electron/ipc";

type PickerActions = {
    onOpenFilePicker: (location?: FilePickerLocation) => void;
    onOpenFolder: () => void;
};

type PickedFileListProps = PickerActions & {
    pickedFiles: PickedFile[];
    onRemove: (ids: string[]) => void;
    onFilesDragStart: () => void;
    onFilesDragEnd: () => void;
};

type FilePickerAreaProps = PickedFileListProps & {
    onDropFiles: (files: File[]) => void | Promise<void>;
    recipient?: string;
    needsRecipient?: boolean;
    isInspecting?: boolean;
};

function createFileDragPreview(fileCount: number) {
    const preview = document.createElement("div");
    preview.className = "file-drag-preview";

    const icon = document.createElement("span");
    icon.className = "file-drag-preview-icon";
    icon.textContent = "↑";

    const text = document.createElement("strong");
    text.textContent = `${fileCount} 个文件`;

    const hint = document.createElement("span");
    hint.textContent = "拖到目标设备发送";

    preview.append(icon, text, hint);
    document.body.appendChild(preview);

    return preview;
}

const locations = [
    { id: "desktop", label: "桌面", Icon: Monitor },
    { id: "documents", label: "文档", Icon: FileText },
    { id: "pictures", label: "图片", Icon: Image },
] as const;

function LocationPicker({ onOpenFilePicker }: Pick<PickerActions, "onOpenFilePicker">) {
    const menu = useRef<HTMLDivElement>(null);
    return (
        <>
            <button type="button" popoverTarget="location-menu" className="location-trigger"
                aria-label="从常用位置选择文件">
                常用位置 <ChevronDown size={14} />
            </button>
            <div id="location-menu" popover="auto" ref={menu} role="group" aria-label="常用位置"
                onToggle={(event) => {
                    if (event.newState === "open") menu.current?.querySelector("button")?.focus();
                }}
                onKeyDown={(event) => {
                    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
                    event.preventDefault();
                    const options = Array.from(event.currentTarget.querySelectorAll("button"));
                    const index = options.findIndex((option) => option === document.activeElement);
                    options[(index + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length].focus();
                }}>
                {locations.map(({ id, label, Icon }) => (
                    <button key={id} type="button" onClick={() => {
                        menu.current?.hidePopover();
                        onOpenFilePicker(id);
                    }}>
                        <Icon size={16} /> {label}
                    </button>
                ))}
            </div>
        </>
    );
}

function DropZone({ onOpenFilePicker, onOpenFolder, recipient, needsRecipient }:
    PickerActions & Pick<FilePickerAreaProps, "recipient" | "needsRecipient">) {
    return (
        <div className="landing-zone">
            <span className="upload-mark"><UploadCloud size={32} strokeWidth={1.7} /></span>
            <strong>{recipient ? <>拖入文件，发送给 <em>{recipient}</em></> : needsRecipient ? "请选择接收设备，或将文件拖到设备上" : "拖入文件或文件夹"}</strong>
            <div className="pick-actions">
                <button className="primary" type="button" onClick={() => onOpenFilePicker()}>
                    <FilePlus2 size={16} />选择文件
                </button>
                <button type="button" onClick={onOpenFolder}><FolderPlus size={16} />选择文件夹</button>
                <LocationPicker onOpenFilePicker={onOpenFilePicker} />
            </div>
            <small><kbd>{window.transmit?.platform === "darwin" ? "⌘ V" : "Ctrl + V"}</kbd> 粘贴图片 · 拖到设备可直接发送</small>
            <img className="home-mascot" alt="" draggable={false} src={sadaharu} />
        </div>
    );
}

export function formatSize(size: number) {
    if (size < 1024) {
        return `${size} B`;
    }
    if (size < 1024 * 1024) {
        return `${(size / 1024).toFixed(1)}KB`;
    }
    if (size < 1024 * 1024 * 1024) {
        return `${(size / 1024 / 1024).toFixed(1)}MB`;
    }
    if (size < 1024 * 1024 * 1024 * 1024) {
        return `${(size / 1024 / 1024 / 1024).toFixed(1)}GB`;
    } else return `${(size / 1024 / 1024 / 1024 / 1024).toFixed(1)}TB`;
}

function getFileIcon(file: PickedFile, size = 40) {
    const fileName = file.name.toLowerCase();
    if (
        file.type?.startsWith("image/") ||
        [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"].some((suffix) =>
            fileName.endsWith(suffix),
        )
    ) {
        return <Image size={size} />;
    }
    if (file.type?.startsWith("video/")) {
        return <Video size={size} />;
    }
    if (
        [".mp4", ".mov", ".avi", ".mkv", ".webm"].some((suffix) =>
            fileName.endsWith(suffix),
        )
    ) {
        return <Video size={size} />;
    }
    if (
        file.type?.startsWith("audio/") ||
        [".mp3", ".wav", ".flac", ".aac", ".m4a"].some((suffix) =>
            fileName.endsWith(suffix),
        )
    ) {
        return <Music size={size} />;
    }
    if (
        [".zip", ".rar", ".7z", ".tar", ".gz"].some((suffix) =>
            fileName.endsWith(suffix),
        )
    ) {
        return <FileArchive size={size} />;
    }
    if (
        [".md", ".txt", ".pdf", ".doc", ".docx"].some((suffix) =>
            fileName.endsWith(suffix),
        )
    ) {
        return <FileText size={size} />;
    } else return <FileIcon size={size} />;
}

function PickedFileList({
    pickedFiles,
    onRemove,
    onOpenFilePicker,
    onOpenFolder,
    onFilesDragStart,
    onFilesDragEnd,
}: PickedFileListProps) {
    const dragPreviewRef = useRef<HTMLDivElement | null>(null);

    if (pickedFiles.length === 0) {
        return null;
    }

    const folderGroups = new Map<
        string,
        { id: string; name: string; files: PickedFile[] }
    >();
    for (const file of pickedFiles) {
        if (!file.folderGroupId) {
            continue;
        }
        const group = folderGroups.get(file.folderGroupId);
        if (group) {
            group.files.push(file);
        } else {
            folderGroups.set(file.folderGroupId, {
                id: file.folderGroupId,
                name: file.folderName ?? "文件夹",
                files: [file],
            });
        }
    }

    const totalSize = pickedFiles.reduce(
        (total, file) => total + file.size,
        0,
    );

    function handleDragStart(event: DragEvent<HTMLDivElement>) {
        if (
            event.target instanceof Element &&
            event.target.closest("button")
        ) {
            event.preventDefault();
            return;
        }

        dragPreviewRef.current?.remove();

        const dragPreview = createFileDragPreview(pickedFiles.length);
        dragPreviewRef.current = dragPreview;

        event.dataTransfer.effectAllowed = "copy";
        event.dataTransfer.setData("text/plain", "picked-files");
        event.dataTransfer.setDragImage(dragPreview, 64, 28);
        onFilesDragStart();
    }

    function handleDragEnd() {
        dragPreviewRef.current?.remove();
        dragPreviewRef.current = null;
        onFilesDragEnd();
    }

    return (
        <div className="file-picker-filled">
            <header className="picked-files-header">
                <div className="picked-files-summary">
                    <span>待发送</span>
                    <strong>
                        {pickedFiles.length} 个文件 · {formatSize(totalSize)}
                    </strong>
                </div>
                <div className="picked-files-actions">
                    <button type="button" onClick={() => onOpenFilePicker()}>
                        <Plus size={14} /> 文件
                    </button>
                    <button type="button" onClick={onOpenFolder}>
                        <Folder size={14} /> 文件夹
                    </button>
                    <button
                        className="is-danger"
                        type="button"
                        onClick={() =>
                            onRemove(pickedFiles.map((file) => file.id))
                        }
                    >
                        <Trash2 size={14} />
                        清空
                    </button>
                </div>
            </header>
            <div
                className="picked-file-list"
                draggable
                onDragStart={handleDragStart}
                onDragEnd={handleDragEnd}
                title="拖到上方在线设备发送"
            >
                {[...folderGroups.values()].map((group) => {
                    const groupSize = group.files.reduce(
                        (total, file) => total + file.size,
                        0,
                    );
                    return (
                        <div
                            key={group.id}
                            className="picked-file-row is-folder"
                            title={`${group.name} · ${group.files.length} 个文件`}
                        >
                            <span className="picked-file-row-icon picked-folder-icon">
                                <Folder size={21} />
                            </span>
                            <span className="picked-file-row-copy">
                                <strong>{group.name}</strong>
                                <small>{group.files.length} 个文件</small>
                            </span>
                            <span className="picked-file-row-size">
                                {formatSize(groupSize)}
                            </span>
                            <button
                                className="picked-file-row-remove"
                                type="button"
                                onClick={() =>
                                    onRemove(
                                        group.files.map((file) => file.id),
                                    )
                                }
                                aria-label={`移除文件夹${group.name}`}
                                title={`移除${group.name}`}
                            >
                                <X size={14} strokeWidth={2} />
                            </button>
                        </div>
                    );
                })}
                {pickedFiles
                    .filter((file) => !file.folderGroupId)
                    .map((file) => (
                        <div
                            key={file.id}
                            className="picked-file-row"
                            title={file.name}
                        >
                            <span className="picked-file-row-icon">
                                {file.preview ? <img src={file.preview} alt="" /> : getFileIcon(file, 21)}
                            </span>
                            <span className="picked-file-row-copy">
                                <strong>{file.name}</strong>
                            </span>
                            <span className="picked-file-row-size">
                                {formatSize(file.size)}
                            </span>
                            <button
                                className="picked-file-row-remove"
                                type="button"
                                onClick={() => onRemove([file.id])}
                                aria-label={`移除${file.name}`}
                                title={`移除${file.name}`}
                            >
                                <X size={14} strokeWidth={2} />
                            </button>
                        </div>
                    ))}
            </div>
        </div>
    );
}

export function FilePickerArea({
    onDropFiles,
    recipient,
    needsRecipient,
    onOpenFolder,
    onOpenFilePicker,
    pickedFiles,
    onRemove,
    onFilesDragStart,
    onFilesDragEnd,
    isInspecting = false,
}: FilePickerAreaProps) {
    const folderGroupIds = new Set(
        pickedFiles.flatMap((file) =>
            file.folderGroupId ? [file.folderGroupId] : [],
        ),
    );
    const visibleEntryCount =
        folderGroupIds.size +
        pickedFiles.filter((file) => !file.folderGroupId).length;
    const fileListDensity =
        visibleEntryCount <= 2
            ? "is-compact"
            : visibleEntryCount <= 4
              ? "is-medium"
              : "is-scrollable";

    async function handleDrop(event: DragEvent) {
        const files = Array.from(event.dataTransfer.files);
        event.preventDefault();
        if (files.length > 0 && !isInspecting) {
            await onDropFiles(files);
        }
    }
    return (
        <section
            className={
                pickedFiles.length === 0
                    ? "file-picker-area is-empty"
                    : `file-picker-area has-files ${fileListDensity}`
            }
            aria-busy={isInspecting}
            onDrop={(event) => {
                void handleDrop(event);
            }}
            onDragOver={(event) => {
                event.preventDefault();
            }}
        >
            {pickedFiles.length === 0 ? (
                <DropZone
                    onOpenFilePicker={onOpenFilePicker}
                    onOpenFolder={onOpenFolder}
                    recipient={recipient}
                    needsRecipient={needsRecipient}
                />
            ) : (
                <PickedFileList
                    onOpenFolder={onOpenFolder}
                    pickedFiles={pickedFiles}
                    onRemove={onRemove}
                    onOpenFilePicker={onOpenFilePicker}
                    onFilesDragStart={onFilesDragStart}
                    onFilesDragEnd={onFilesDragEnd}
                />
            )}
            {isInspecting && (
                <div className="file-picker-scan-status" role="status">
                    <LoaderCircle size={20} />
                    <span>正在读取文件夹…</span>
                </div>
            )}
        </section>
    );
}
