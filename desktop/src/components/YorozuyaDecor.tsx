import elizabeth from "../assets/yorozuya/elizabeth.png";

type ElizabethEmptyStateProps = {
    title: string;
    detail?: string;
};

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
