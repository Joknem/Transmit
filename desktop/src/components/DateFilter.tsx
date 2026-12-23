import { useId, useRef, useState, type KeyboardEvent } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { day } from "../history-model";

const weekdays = ["一", "二", "三", "四", "五", "六", "日"];
const format = (date: Date) => day(date.toISOString());

export function monthGrid(date: Date) {
    const year = date.getFullYear();
    const month = date.getMonth();
    const offset = (new Date(year, month, 1).getDay() + 6) % 7;
    return Array.from({ length: 42 }, (_, i) => new Date(year, month, i + 1 - offset, 12));
}

export function shiftMonth(date: Date, delta: number) {
    const year = date.getFullYear();
    const month = date.getMonth() + delta;
    const last = new Date(year, month + 1, 0).getDate();
    return new Date(year, month, Math.min(date.getDate(), last), 12);
}

export function DateFilter({ value, onChange }: { value: string; onChange: (date: string) => void }) {
    const id = useId();
    const panel = useRef<HTMLDivElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const [cursor, setCursor] = useState(() => value ? new Date(value + "T12:00:00") : new Date());
    const today = format(new Date());
    const activeDay = format(cursor);

    function focus(date: Date) {
        setCursor(date);
        requestAnimationFrame(() => {
            if (panel.current?.matches(":popover-open"))
                panel.current.querySelector<HTMLButtonElement>('[data-day="' + format(date) + '"]')?.focus();
        });
    }

    function select(date: string) {
        onChange(date);
        panel.current?.hidePopover();
        trigger.current?.focus();
    }

    function navigate(event: KeyboardEvent<HTMLDivElement>) {
        const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
        if (event.key === "PageUp" || event.key === "PageDown") {
            focus(shiftMonth(cursor, event.key === "PageUp" ? -1 : 1));
        } else if (Object.prototype.hasOwnProperty.call(offsets, event.key)) {
            const next = new Date(cursor);
            next.setDate(cursor.getDate() + offsets[event.key]);
            focus(next);
        } else return;
        event.preventDefault();
    }

    return <>
        <button type="button" className="date-trigger" popoverTarget={id} ref={trigger}
            data-selected={!!value} aria-label={value ? "筛选日期 " + value : "筛选日期"} aria-haspopup="dialog">
            <CalendarDays size={15} />{value ? value.replace(/-/g, "/") : "全部日期"}
        </button>
        <div className="date-menu" popover="auto" id={id} ref={panel} role="dialog" aria-label="筛选日期"
            onToggle={event => {
                if (event.newState === "open") focus(value ? new Date(value + "T12:00:00") : new Date());
            }}>
            <header>
                <button type="button" aria-label="上个月" onClick={() => setCursor(shiftMonth(cursor, -1))}>
                    <ChevronLeft size={16} />
                </button>
                <strong aria-live="polite">{cursor.getFullYear()} 年 {cursor.getMonth() + 1} 月</strong>
                <button type="button" aria-label="下个月" onClick={() => setCursor(shiftMonth(cursor, 1))}>
                    <ChevronRight size={16} />
                </button>
            </header>
            <div className="month-grid" onKeyDown={navigate}>
                {weekdays.map(label => <span key={label}>{label}</span>)}
                {monthGrid(cursor).map(date => {
                    const key = format(date);
                    return <button type="button" key={key} data-day={key} aria-pressed={value === key}
                        aria-current={key === today ? "date" : undefined} aria-label={key}
                        data-outside={date.getMonth() !== cursor.getMonth()}
                        tabIndex={key === activeDay ? 0 : -1}
                        onClick={() => select(key)}>{date.getDate()}</button>;
                })}
            </div>
            <footer>
                <button type="button" onClick={() => select("")}>清除</button>
                <button type="button" onClick={() => select(today)}>今天</button>
            </footer>
        </div>
    </>;
}
