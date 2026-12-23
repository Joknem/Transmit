import { ArrowLeftRight, Clock3, FolderOpen, Settings } from "lucide-react";

const items = [
    { id: "send", label: "互传", Icon: ArrowLeftRight },
    { id: "receive", label: "文件浏览", Icon: FolderOpen },
    { id: "history", label: "历史", Icon: Clock3 },
    { id: "settings", label: "设置", Icon: Settings },
] as const;

export type AppSection = typeof items[number]["id"];

export function TopNav({ active, onSelect, updateDot }: {
    active: AppSection;
    updateDot?: boolean;
    onSelect: (section: AppSection) => void;
}) {
    return (
        <nav className="top-nav no-drag" aria-label="主导航">
            {items.map(({ id, label, Icon }) => (
                <button key={id} type="button" onClick={() => onSelect(id)}
                    aria-current={id === active ? "page" : undefined}>
                    <Icon size={16} />{label}
                    {id === "settings" && updateDot && <i className="update-dot" role="img" aria-label="有可用更新" />}
                </button>
            ))}
        </nav>
    );
}
