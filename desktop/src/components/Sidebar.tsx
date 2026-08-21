import { Clock3, Download, Send } from "lucide-react";
import { SidebarMascot } from "./YorozuyaDecor";

export type AppSection = "send" | "receive" | "history";

type SidebarItem = {
    id: AppSection;
    label: string;
    icon: typeof Send;
};

const items: SidebarItem[] = [
    { id: "send", label: "发送", icon: Send },
    { id: "receive", label: "接收", icon: Download },
    { id: "history", label: "历史", icon: Clock3 },
];

type SidebarProps = {
    active: AppSection;
    onSelect: (section: AppSection) => void;
};

export function Sidebar({
    active,
    onSelect,
}: SidebarProps) {
    return (
        <aside className="sidebar" aria-label="主导航">
            <nav>
                {items.map((item) => {
                    const Icon = item.icon;
                    return (
                        <button
                            className={
                                item.id === active
                                    ? "nav-item active"
                                    : "nav-item"
                            }
                            key={item.id}
                            type="button"
                            onClick={() => onSelect(item.id)}
                            aria-current={
                                item.id === active ? "page" : undefined
                            }
                        >
                            <Icon size={23} strokeWidth={2.1} />
                            <span>{item.label}</span>
                        </button>
                    );
                })}
            </nav>
            <SidebarMascot />
        </aside>
    );
}
