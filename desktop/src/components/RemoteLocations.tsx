import { contextMenu, copyAction } from "./DeskOverlays";
import { Clock3, Folder, FolderSync, ListX, Pencil, Star, X } from "lucide-react";
import type { Device } from "../types";
import { useState } from "react";
import { ProjectDialog } from "./ProjectDialog";
import type { Project, useRemoteLocations } from "../remote-locations";

type Props = ReturnType<typeof useRemoteLocations> & {
    active: boolean;
    devices: Device[];
    selected?: Device;
    current?: string;
    busy: boolean;
    dragging?: string;
    drag: (path?: string) => void;
    open: (device: Device, path: string) => void;
};

function basename(path: string) {
    return path.slice(path.lastIndexOf("/") + 1) || "/";
}

export function RemoteLocations({ active: visiblePanel, devices, selected, current, busy, dragging, drag, open, locations, changeLocation, saveFailed }: Props) {
    const [editing, setEditing] = useState<{ id: string; value: Project }>();
    const [before, setBefore] = useState<string>();
    const target = devices.find(device => device.id === editing?.id);
    const visible = selected ? [selected] : devices;

    function group(kind: "pinned" | "recent") {
        const pinned = kind === "pinned";
        const title = pinned ? "常用路径" : "最近访问";
        const items = visible.flatMap(device =>
            (locations.get(device.id)?.[kind] ?? []).map(path => {
                const project = locations.get(device.id)?.projects?.find(item => item.path === path);
                return { device, path, project, name: project?.name || basename(path) };
            })
        );
        if (!items.length && !(pinned && selected && current)) return null;


        return <section className={`location-group locations-${kind}`} aria-label={title}
            data-drop={pinned && !!dragging && !before}
            onDragOver={event => {
                if (!selected || !dragging || !pinned) return;
                event.preventDefault();
                const row = (event.target as Element).closest<HTMLElement>(".location-item");
                const rect = row?.getBoundingClientRect();
                setBefore(row && rect && event.clientY > rect.y + rect.height / 2
                    ? (row.nextElementSibling as HTMLElement | null)?.dataset.path : row?.dataset.path);
            }}
            onDrop={event => {
                if (!selected || !dragging || !pinned) return;
                event.preventDefault();
                changeLocation(selected.id, { type: "pin", path: dragging, before });
                setBefore(undefined);
                drag();
            }}>
            <div className="receive-section-label-row">
                <span className="receive-section-label">{title}</span>
                {!pinned && selected && <button type="button" title="清空此设备的最近访问" aria-label="清空此设备的最近访问"
                    onClick={() => changeLocation(selected.id, { type: "clear" })}>
                    <ListX size={15} />
                </button>}
            </div>
            {!items.length && selected && current && <button type="button" className="location-link add-location"
                disabled={busy} onClick={() => changeLocation(selected.id, { type: "toggle", path: current })}>
                <Star size={15} />收藏当前目录
            </button>}
            {items.map(({ device, path, name, project }) => {
                const Icon = project?.directory ? FolderSync : pinned ? Folder : Clock3;
                const active = device.id === selected?.id && path === current;
                const parent = path.slice(0, path.lastIndexOf("/")) || "/";
                const duplicate = items.some(item => item.device.id === device.id && item.path !== path && item.name === name);
                const detail = !selected && devices.length > 1 ? device.name : "";
                const hint = [detail, duplicate ? parent : ""].filter(Boolean).join(" · ");
                return <div className="location-item" data-path={path} data-before={pinned && !!dragging && before === path}
                    onContextMenu={event => contextMenu(event, [
                        !busy && device.state === "在线" && !active && { label: "打开目录", run: () => open(device, path) },
                        copyAction("复制完整路径", path),
                        pinned && { label: "编辑常用路径", run: () => setEditing({ id: device.id,
                            value: project ?? { path, name: "", directory: "" } }) },
                        { label: pinned ? "取消收藏" : "加入常用路径", danger: pinned,
                            run: () => changeLocation(device.id, { type: "toggle", path }) },
                    ])}
                    key={JSON.stringify([device.id, path])}>
                    <button type="button" className="location-link" title={device.name + " · " + path + (project?.directory ? "\n→ " + project.directory : "")}
                        draggable={!!selected && !busy}
                        onDragStart={event => {
                            event.dataTransfer.setData("application/x-transmit-folder", path);
                            event.dataTransfer.effectAllowed = "copyMove";
                            drag(path);
                        }}
                        onDragEnd={() => { setBefore(undefined); drag(); }}
                        aria-current={active ? "location" : undefined}
                        disabled={busy || device.state !== "在线"}
                        onClick={() => { if (!active) open(device, path); }}>
                        <Icon size={15} />
                        <span><span>{name}</span>{hint && <small><bdi>{hint}</bdi></small>}</span>
                    </button>
                    {pinned && <button type="button" className="location-action edit-location"
                        aria-label={`编辑常用路径 ${name}`} title="项目名称与保存位置"
                        onClick={() => setEditing({ id: device.id, value: project ?? { path, name: "", directory: "" } })}>
                        <Pencil size={13} />
                    </button>}
                    {pinned && <button type="button" className="location-action remove-location"
                        aria-label={`取消收藏 ${path}`} title="取消收藏"
                        onClick={() => changeLocation(device.id, { type: "toggle", path })}>
                        <X size={13} />
                    </button>}
                </div>;
            })}
        </section>;
    }

    return <>
        {group("pinned")}
        {group("recent")}
        {visiblePanel && editing && target && <ProjectDialog device={target.name} project={editing.value}
            onClose={() => setEditing(undefined)} onSave={project => {
                changeLocation(target.id, { type: "project", project });
                setEditing(undefined);
            }} />}
        {saveFailed && <p className="receive-no-device" role="status">路径仅在本次浏览中保留</p>}
    </>;
}
