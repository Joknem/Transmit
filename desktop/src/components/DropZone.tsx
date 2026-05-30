import { UploadCloud } from "lucide-react";

export function DropZone() {
  return (
    <button className="drop-zone" type="button">
      <span className="drop-icon">
        <UploadCloud size={38} strokeWidth={2.2} />
      </span>
      <strong>拖拽文件到这里</strong>
      <span>或点击选择文件 / 文件夹</span>
    </button>
  );
}
