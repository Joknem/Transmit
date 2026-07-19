import type { PickedFile } from "../types";
import { X, Plus } from "lucide-react";
import { UploadCloud } from "lucide-react";
import {
    File as FileIcon,
    FileArchive,
    FileText,
    Image,
    Music,
    Video,
} from "lucide-react";
import { useRef, type DragEvent } from "react";

type PickedFileListProps = {
    pickedFiles: PickedFile[];
    onRemove: (id: string) => void;
    onOpenFilePicker: () => void;
    onFilesDragStart: () => void;
    onFilesDragEnd: () => void;
};

type FilePickerAreaProps = {
    onDropFiles: (files: File[]) => void;
    onOpenFilePicker: () => void;
    pickedFiles: PickedFile[];
    onRemove: (id: string) => void;
    onFilesDragStart: () => void;
    onFilesDragEnd: () => void;
};

type DropZoneProps = {
    onOpenFilePicker: () => void;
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

function DropZone({ onOpenFilePicker }: DropZoneProps) {
    return (
        <div className="drop-zone">
            <button
                className="drop-icon"
                type="button"
                onClick={onOpenFilePicker}
            >
                <UploadCloud size={38} strokeWidth={2.2} />
            </button>
            <strong>拖拽文件到这里</strong>
            <span>或点击图标选择文件</span>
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

function getFileIcon(file: PickedFile) {
    const fileName = file.name.toLowerCase();
    if (
        file.type?.startsWith("image/") ||
        [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"].some((suffix) =>
            fileName.endsWith(suffix),
        )
    ) {
        return <Image size={40} />;
    }
    if (file.type?.startsWith("video/")) {
        return <Video size={40} />;
    }
    if (
        [".mp4", ".mov", ".avi", ".mkv", ".webm"].some((suffix) =>
            fileName.endsWith(suffix),
        )
    ) {
        return <Video size={40} />;
    }
    if (
        file.type?.startsWith("audio/") ||
        [".mp3", ".wav", ".flac", ".aac", ".m4a"].some((suffix) =>
            fileName.endsWith(suffix),
        )
    ) {
        return <Music size={40} />;
    }
    if (
        [".zip", ".rar", ".7z", ".tar", ".gz"].some((suffix) =>
            fileName.endsWith(suffix),
        )
    ) {
        return <FileArchive size={40} />;
    }
    if (
        [".md", ".txt", ".pdf", ".doc", ".docx"].some((suffix) =>
            fileName.endsWith(suffix),
        )
    ) {
        return <FileText size={40} />;
    } else return <FileIcon size={40} />;
}

function PickedFileList({
    pickedFiles,
    onRemove,
    onOpenFilePicker,
    onFilesDragStart,
    onFilesDragEnd,
}: PickedFileListProps) {
    const dragPreviewRef = useRef<HTMLDivElement | null>(null);

    if (pickedFiles.length === 0) {
        return null;
    }
    return (
        <div
            className="file-picker-filled"
            onWheel={(event) => {
                event.currentTarget.scrollLeft += event.deltaY;
            }}
            draggable
            onDragStart={(event) => {
                dragPreviewRef.current?.remove();

                const dragPreview = createFileDragPreview(pickedFiles.length);
                dragPreviewRef.current = dragPreview;

                event.dataTransfer.effectAllowed = "copy";
                event.dataTransfer.setData("text/plain", "picked-files");
                event.dataTransfer.setDragImage(dragPreview, 64, 28);
                onFilesDragStart();
            }}
            onDragEnd={() => {
                dragPreviewRef.current?.remove();
                dragPreviewRef.current = null;
                onFilesDragEnd();
            }}
        >
            <div className="picked-file-list">
                {pickedFiles.map((file) => (
                    <div
                        key={file.id}
                        className="picked-file-card"
                        title={file.name}
                    >
                        <button
                            className="picked-file-remove"
                            type="button"
                            onClick={() => onRemove(file.id)}
                            aria-label={`移除${file.name}`}
                        >
                            <X size={12} strokeWidth={2} />
                        </button>
                        <span className="picked-file-icon">
                            {getFileIcon(file)}
                        </span>
                        <strong className="picked-file-name">
                            {file.name}
                        </strong>
                        <span className="picked-file-size">
                            {formatSize(file.size)}
                        </span>
                    </div>
                ))}
                <button
                    type="button"
                    onClick={onOpenFilePicker}
                    className="file-picker-add"
                >
                    <Plus />
                </button>
            </div>
        </div>
    );
}

export function FilePickerArea({
    onDropFiles,
    onOpenFilePicker,
    pickedFiles,
    onRemove,
    onFilesDragStart,
    onFilesDragEnd,
}: FilePickerAreaProps) {
    function handleDrop(event: DragEvent) {
        const files = Array.from(event.dataTransfer.files);
        event.preventDefault();
        if (files.length > 0) {
            onDropFiles(files);
        }
    }
    return (
        <section
            className="file-picker-area"
            onDrop={(event) => {
                handleDrop(event);
            }}
            onDragOver={(event) => {
                event.preventDefault();
            }}
        >
            {pickedFiles.length === 0 ? (
                <DropZone onOpenFilePicker={onOpenFilePicker} />
            ) : (
                <PickedFileList
                    pickedFiles={pickedFiles}
                    onRemove={onRemove}
                    onOpenFilePicker={onOpenFilePicker}
                    onFilesDragStart={onFilesDragStart}
                    onFilesDragEnd={onFilesDragEnd}
                />
            )}
        </section>
    );
}
