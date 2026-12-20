import { useEffect, useState } from "react";

export function WindowControls() {
    const isWindows = window.transmit?.platform === "win32";
    const [isMaximized, setIsMaximized] = useState(false);

    useEffect(() => {
        const transmit = window.transmit;
        if (!isWindows || !transmit) {
            return;
        }

        let isActive = true;
        const unsubscribe = transmit.onWindowMaximizedChange((maximized) => {
            if (isActive) {
                setIsMaximized(maximized);
            }
        });

        void transmit
            .isWindowMaximized()
            .then((maximized) => {
                if (isActive) {
                    setIsMaximized(maximized);
                }
            })
            .catch((error) => {
                console.log("无法读取窗口状态", error);
            });

        return () => {
            isActive = false;
            unsubscribe();
        };
    }, [isWindows]);

    if (!isWindows) {
        return null;
    }

    const minimize = () => {
        void window.transmit?.minimizeWindow().catch((error) => {
            console.log("无法最小化窗口", error);
        });
    };

    const toggleMaximize = () => {
        void window.transmit
            ?.toggleMaximizeWindow()
            .then(setIsMaximized)
            .catch((error) => {
                console.log("无法切换窗口大小", error);
            });
    };

    const close = () => {
        void window.transmit?.closeWindow().catch((error) => {
            console.log("无法关闭窗口", error);
        });
    };

    return (
        <div className="window-controls" role="group" aria-label="窗口控制">
            <button
                className="window-control window-control-minimize"
                type="button"
                aria-label="最小化窗口"
                title="最小化"
                onClick={minimize}
            >
                <span className="window-control-glyph" aria-hidden="true" />
            </button>
            <button
                className="window-control window-control-maximize"
                type="button"
                aria-label={isMaximized ? "还原窗口" : "最大化窗口"}
                title={isMaximized ? "还原" : "最大化"}
                onClick={toggleMaximize}
            >
                <span
                    className={[
                        "window-control-glyph",
                        isMaximized ? "is-restore" : "",
                    ]
                        .filter(Boolean)
                        .join(" ")}
                    aria-hidden="true"
                />
            </button>
            <button
                className="window-control window-control-close"
                type="button"
                aria-label="收起到托盘"
                title="收起到托盘，保持后台运行"
                onClick={close}
            >
                <span className="window-control-glyph" aria-hidden="true" />
            </button>
        </div>
    );
}
