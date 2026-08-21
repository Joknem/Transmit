import elizabeth from "../assets/yorozuya/elizabeth.png";
import justaway from "../assets/yorozuya/justaway.png";
import sadaharu from "../assets/yorozuya/sadaharu.png";

type ElizabethEmptyStateProps = {
    title: string;
    detail?: string;
};

export function SidebarMascot() {
    return (
        <div className="sidebar-mascot" aria-hidden="true">
            <span className="sidebar-wave" />
            <img
                src={sadaharu}
                alt=""
                draggable={false}
            />
            <span className="mascot-placard">
                <strong>糖 分</strong>
            </span>
        </div>
    );
}

export function ElizabethEmptyState({
    title,
    detail,
}: ElizabethEmptyStateProps) {
    return (
        <div className="elizabeth-empty-state">
            <div className="elizabeth-figure">
                <img
                    src={elizabeth}
                    alt=""
                    aria-hidden="true"
                    draggable={false}
                />
            </div>
            <strong>{title}</strong>
            {detail && <span>{detail}</span>}
        </div>
    );
}

export function JustawayAccent({ compact = false }: { compact?: boolean }) {
    return (
        <img
            className={compact ? "justaway-accent compact" : "justaway-accent"}
            src={justaway}
            alt=""
            aria-hidden="true"
            draggable={false}
        />
    );
}
