import { Clock3, Download, Monitor, Send, Settings } from "lucide-react";

type SidebarItem = {
    id: string;
    label: string;
    icon: typeof Send;
};

const items: SidebarItem[] = [
    { id: "send", label: "发送", icon: Send },
    { id: "receive", label: "接收", icon: Download },
    { id: "devices", label: "设备", icon: Monitor },
    { id: "history", label: "历史", icon: Clock3 },
    { id: "settings", label: "设置", icon: Settings },
];

type SidebarProps = {
    active: string;
};

export function Sidebar({ active }: SidebarProps) {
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
                        >
                            <Icon size={23} strokeWidth={2.1} />
                            <span>{item.label}</span>
                        </button>
                    );
                })}
            </nav>
            <div className="sidebar-art">
                <div className="wave wave-one" />
                <div className="wave wave-two" />
                <div className="mini-transfer">
                    <Send size={17} />
                </div>
            </div>
        </aside>
    );
}
