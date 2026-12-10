import { useEffect, useRef, useState, type ComponentProps } from "react";
import { createPortal } from "react-dom";
import { CalendarDays, ChevronLeft, ChevronRight, X } from "lucide-react";
import { formatDate, maskDate, parseDate } from "@/lib/date";
import { Input } from "@/components/ui/input";

type DateInputProps = Omit<ComponentProps<typeof Input>, "type" | "value" | "onChange" | "min" | "max"> & {
  value: string; min?: string; max?: string; rangeStart?: string; rangeEnd?: string; onValueChange: (value: string) => void;
};

const monthNames = ["Січень", "Лютий", "Березень", "Квітень", "Травень", "Червень", "Липень", "Серпень", "Вересень", "Жовтень", "Листопад", "Грудень"];
const weekDays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Нд"];

function fromIso(value: string) {
  const [year, month, day] = value.split("-").map(Number);
  return year && month && day ? new Date(year, month - 1, day) : null;
}

function toIso(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getMonthDays(month: Date) {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const mondayOffset = (first.getDay() + 6) % 7;
  const start = new Date(first.getFullYear(), first.getMonth(), 1 - mondayOffset);
  return Array.from({ length: 42 }, (_, index) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + index));
}

function DateCalendar({ value, min, max, rangeStart, rangeEnd, onSelect, onClose }: { value: string; min?: string; max?: string; rangeStart?: string; rangeEnd?: string; onSelect: (value: string) => void; onClose: () => void }) {
  const selected = fromIso(value || rangeStart || rangeEnd || "");
  const today = new Date();
  const [month, setMonth] = useState(() => selected ?? today);
  const initialButton = useRef<HTMLButtonElement>(null);
  const todayIso = toIso(today);
  const todayDisabled = Boolean((min && todayIso < min) || (max && todayIso > max));

  useEffect(() => {
    initialButton.current?.focus();
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  const changeMonth = (offset: number) => setMonth((current) => new Date(current.getFullYear(), current.getMonth() + offset, 1));

  return createPortal(
    <div className="date-calendar-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="date-calendar" role="dialog" aria-modal="true" aria-labelledby="date-calendar-title" onClick={(event) => event.stopPropagation()}>
        <header className="date-calendar-header">
          <div><span>Оберіть дату</span><strong id="date-calendar-title">{monthNames[month.getMonth()]} {month.getFullYear()}</strong></div>
          <button type="button" className="date-calendar-close" aria-label="Закрити календар" onClick={onClose}><X /></button>
        </header>
        <div className="date-calendar-navigation">
          <button type="button" aria-label="Попередній місяць" onClick={() => changeMonth(-1)}><ChevronLeft /></button>
          <span>{monthNames[month.getMonth()]} {month.getFullYear()}</span>
          <button type="button" aria-label="Наступний місяць" onClick={() => changeMonth(1)}><ChevronRight /></button>
        </div>
        <div className="date-calendar-weekdays" aria-hidden="true">{weekDays.map((day) => <span key={day}>{day}</span>)}</div>
        <div className="date-calendar-grid">{getMonthDays(month).map((date) => {
          const iso = toIso(date);
          const isSelected = iso === value;
          const isToday = iso === todayIso;
          const isDisabled = Boolean((min && iso < min) || (max && iso > max));
          const isRangeEdge = !isSelected && (iso === rangeStart || iso === rangeEnd);
          const isInRange = Boolean(rangeStart && rangeEnd && iso > rangeStart && iso < rangeEnd);
          return <button
            ref={isSelected || (!value && isToday) ? initialButton : undefined}
            type="button"
            key={iso}
            className={`${date.getMonth() === month.getMonth() ? "" : "outside-month"}${isToday ? " is-today" : ""}${isInRange ? " is-in-range" : ""}${isRangeEdge ? " is-range-edge" : ""}${isSelected ? " is-selected" : ""}`}
            aria-label={formatDate(iso)}
            aria-current={isToday ? "date" : undefined}
            aria-pressed={isSelected}
            disabled={isDisabled}
            onClick={() => onSelect(iso)}
          >{date.getDate()}</button>;
        })}</div>
        <footer className="date-calendar-footer"><button type="button" disabled={todayDisabled} onClick={() => onSelect(todayIso)}>Сьогодні</button><button type="button" onClick={onClose}>Закрити</button></footer>
      </section>
    </div>,
    document.body,
  );
}

export function DateInput({ value, onValueChange, min, max, rangeStart, rangeEnd, ...props }: DateInputProps) {
  const [display, setDisplay] = useState(() => value ? formatDate(value, "") : "");
  const [open, setOpen] = useState(false);

  useEffect(() => setDisplay(value ? formatDate(value, "") : ""), [value]);

  const select = (next: string) => {
    setDisplay(formatDate(next, ""));
    onValueChange(next);
    setOpen(false);
  };

  return <div className="date-input-row">
    <Input {...props} type="text" inputMode="numeric" autoComplete="off" placeholder="дд/мм/рррр" maxLength={10} pattern="\d{2}/\d{2}/\d{4}" value={display} onChange={(event) => {
      const next = maskDate(event.target.value);
      const parsed = parseDate(next);
      setDisplay(next);
      onValueChange(parsed && (!min || parsed >= min) && (!max || parsed <= max) ? parsed : "");
    }} />
    <button className="date-picker-button" type="button" disabled={props.disabled} aria-label="Вибрати дату в календарі" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}><CalendarDays /></button>
    {open && <DateCalendar value={value} min={min} max={max} rangeStart={rangeStart} rangeEnd={rangeEnd} onSelect={select} onClose={() => setOpen(false)} />}
  </div>;
}
