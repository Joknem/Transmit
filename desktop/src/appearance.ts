import { useLayoutEffect, useState } from "react";

export const appearances = { light: "浅色", dark: "深色", system: "跟随系统" } as const;
type Appearance = keyof typeof appearances;
const key = "transmit:appearance";

export function useAppearance() {
    const [mode, setMode] = useState<Appearance>(() => {
        const saved = window.localStorage.getItem(key);
        return saved === "system" || saved === "dark" ? saved : "light";
    });
    useLayoutEffect(() => {
        const media = mode === "system" ? window.matchMedia?.("(prefers-color-scheme: dark)") : undefined;
        const apply = () => {
            document.documentElement.dataset.theme = mode === "dark" || media?.matches ? "dark" : "light";
        };
        window.localStorage.setItem(key, mode);
        apply();
        media?.addEventListener("change", apply);
        return () => media?.removeEventListener("change", apply);
    }, [mode]);
    return [mode, setMode] as const;
}
