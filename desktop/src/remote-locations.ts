import { useEffect, useState } from "react";

export type Project = { path: string; name: string; directory: string };
export type Locations = {
    pinned: string[];
    recent: string[];
    projects?: Project[];
    lastDirectory?: string;
};

export function matchedProject(locations: Locations, path: string) {
    return locations.projects?.filter(project => project.directory &&
        (path === project.path || path.startsWith(project.path === "/" ? "/" : project.path + "/"))
    ).sort((a, b) => b.path.length - a.path.length)[0];
}

function validDirectory(value: unknown): value is string {
    return typeof value === "string" && !value.includes("\0") && /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(value);
}
export const emptyLocations: Locations = { pinned: [], recent: [] };
const storageKey = "transmit:remote-locations:v1";
const recentLimit = 8;

function paths(values: unknown): string[] {
    if (!Array.isArray(values)) return [];
    return [...new Set(values.filter((path): path is string =>
        typeof path === "string" && path.startsWith("/") && !path.includes("\0")
    ))];
}

export function readLocations() {
    const result = new Map<string, Locations>();
    try {
        const data: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
        if (Array.isArray(data)) {
            for (const pair of data) {
                if (!Array.isArray(pair) || typeof pair[0] !== "string" || !pair[1]) continue;
                const pinned = paths(pair[1].pinned);
                const recent = paths(pair[1].recent).filter(path => !pinned.includes(path));
                const item: Locations = { pinned, recent: recent.slice(0, recentLimit) };
                if (validDirectory(pair[1].lastDirectory)) item.lastDirectory = pair[1].lastDirectory;
                if (Array.isArray(pair[1].projects)) {
                    item.projects = pair[1].projects.filter((project: Project) => project &&
                        pinned.includes(project.path) && typeof project.name === "string" &&
                        (project.directory === "" || validDirectory(project.directory)));
                }
                result.set(pair[0], item);
            }
        }
    } catch {
        // Browsing is still available when local preferences cannot be read.
    }
    return result;
}

type Action = { type: "pin"; path: string; before?: string }
    | { type: "project"; project: Project } | { type: "directory"; directory: string }
    | { type: "visit" | "toggle"; path: string } | { type: "clear" };

export function updateLocations(current: Locations, action: Action): Locations {
    const { pinned, recent } = current;
    if (action.type === "clear") return { ...current, recent: [] };
    if (action.type === "directory") return { ...current, lastDirectory: action.directory };
    if (action.type === "project") {
        const { project } = action;
        if (!pinned.includes(project.path)) return current;
        return { ...current, projects: [...(current.projects ?? []).filter(item => item.path !== project.path), project] };
    }
    const path = action.path;
    if (!path.startsWith("/")) return current;
    if (action.type === "pin") {
        if (path === action.before) return current;
        const order = pinned.filter(item => item !== path);
        const index = action.before ? order.indexOf(action.before) : -1;
        order.splice(index < 0 ? order.length : index, 0, path);
        return { ...current, pinned: order, recent: recent.filter(item => item !== path) };
    }
    if (action.type === "toggle") {
        if (pinned.includes(path)) return {
            ...current, pinned: pinned.filter(item => item !== path),
            projects: current.projects?.filter(item => item.path !== path),
        };
        return { ...current, pinned: [path, ...pinned], recent: recent.filter(item => item !== path) };
    }
    if (pinned.includes(path) || recent[0] === path) return current;
    return { ...current, recent: [path, ...recent.filter(item => item !== path)].slice(0, recentLimit) };
}

export function useRemoteLocations() {
    const [locations, setLocations] = useState(readLocations);
    const [saveFailed, setSaveFailed] = useState(false);

    useEffect(() => {
        if (!locations.size) return;
        try {
            localStorage.setItem(storageKey, JSON.stringify([...locations]));
            setSaveFailed(false);
        } catch {
            setSaveFailed(true);
        }
    }, [locations]);

    function changeLocation(id: string, action: Action) {
        setLocations(previous => {
            const current = previous.get(id) ?? emptyLocations;
            const next = updateLocations(current, action);
            return next === current ? previous : new Map(previous).set(id, next);
        });
    }

    return { locations, changeLocation, saveFailed };
}
