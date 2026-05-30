import type { LucideIcon } from "lucide-react";
import { Check, Pause, X } from "lucide-react";

export type TransferItemData = {
  id: string;
  fileName: string;
  size: string;
  progress: number;
  speed: string;
  status: "running" | "complete";
  icon: LucideIcon;
  color: "blue" | "amber" | "orange";
};

type TransferItemProps = {
  transfer: TransferItemData;
};

export function TransferItem({ transfer }: TransferItemProps) {
  const Icon = transfer.icon;
  const isComplete = transfer.status === "complete";

  return (
    <article className="transfer-item">
      <span className={`file-icon ${transfer.color}`}>
        <Icon size={24} strokeWidth={2} />
      </span>

      <div className="file-meta">
        <strong>{transfer.fileName}</strong>
        <span>{transfer.size}</span>
      </div>

      <div className="progress-track" aria-label={`${transfer.fileName} 进度 ${transfer.progress}%`}>
        <span
          className={isComplete ? "progress-fill complete" : "progress-fill"}
          style={{ width: `${transfer.progress}%` }}
        />
      </div>

      <span className={isComplete ? "speed complete" : "speed"}>{transfer.speed}</span>

      <div className="row-actions">
        {isComplete ? (
          <span className="complete-mark" aria-label="已完成">
            <Check size={19} />
          </span>
        ) : (
          <>
            <button className="round-button" type="button" aria-label="暂停">
              <Pause size={17} />
            </button>
            <button className="round-button" type="button" aria-label="取消">
              <X size={18} />
            </button>
          </>
        )}
      </div>
    </article>
  );
}
