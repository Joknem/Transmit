import { FolderOpen, X } from "lucide-react";
import { useState } from "react";
import type { Project } from "../remote-locations";
import { usePanelFocus } from "./usePanelFocus";

type Props = {
    project: Project;
    device: string;
    onClose: () => void;
    onSave: (value: Project) => void;
};

export function ProjectDialog({ project, device, onClose, onSave }: Props) {
    const [name, setName] = useState(project.name);
    const [directory, setDirectory] = useState(project.directory);
    const [error, setError] = useState(false);
    const focus = usePanelFocus(onClose);
    async function pick() {
        try {
            const chosen = await window.transmit?.pickDownloadDirectory();
            if (chosen?.path) setDirectory(chosen.path);
            setError(false);
        } catch {
            setError(true);
        }
    }
    return <div className="browser-overlay">
        <section {...focus} role="dialog" aria-modal="true" aria-label="编辑常用路径" className="project-editor">
            <header><strong>编辑常用路径</strong>
                <button type="button" aria-label="关闭" onClick={onClose}><X size={16} /></button>
            </header>
            <small>{device} · {project.path}</small>
            <form onSubmit={event => {
                event.preventDefault();
                onSave({ ...project, name: name.trim(), directory });
            }}>
                <label>项目名称
                    <input value={name} maxLength={64} placeholder={project.path.split("/").pop() || "/"}
                        onChange={event => setName(event.target.value)} />
                </label>
                <div>本机保存位置 <small>含远端子目录</small></div>
                <div className="project-destination">
                    <button type="button" onClick={() => void pick()} title={directory}>
                        <FolderOpen size={16} /><span>{directory || "选择本机目录"}</span>
                    </button>
                    {directory && <button type="button" onClick={() => setDirectory("")}>解除配对</button>}
                </div>
                {error && <small role="alert">无法选择本机目录</small>}
                <footer><button type="button" onClick={onClose}>取消</button><button type="submit">保存</button></footer>
            </form>
        </section>
    </div>;
}
