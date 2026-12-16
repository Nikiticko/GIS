import { useEffect, useState, type CSSProperties, type FormEvent } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, type Employee, type EmployeeAbsence, type ScheduleRow } from "@/lib/api";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DateInput } from "@/components/ui/date-input";
import { addDays, assignProjectCalendarLanes, getWeekDays, localDate } from "@/lib/project-utils";
import { formatDate } from "@/lib/date";

export function ProductionEmployeeSchedule({ employees, rows, onOpen, canManage }: {
  employees: Employee[]; rows: ScheduleRow[]; onOpen: (id: string) => void; canManage: boolean;
}) {
  const [mode, setMode] = useState<"week" | "month">("week");
  const [anchor, setAnchor] = useState(() => new Date());
  const [absences, setAbsences] = useState<EmployeeAbsence[]>([]);
  const [selected, setSelected] = useState<{ employeeId: string; day: string } | null>(null);
  const [editing, setEditing] = useState<EmployeeAbsence | null>(null);
  const [form, setForm] = useState<{ employeeId: string; start: string; end: string; reason: string } | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => { let active = true; void api.employeeAbsences().then((items) => { if (active) setAbsences(items); }).catch(() => { if (active) setError("Не вдалося завантажити записи відсутності."); }); return () => { active = false; }; }, []);
  const closeForm = () => { setForm(null); setEditing(null); setSelected(null); setError(""); };
  const openForm = (employeeId: string, start = "", end = "", item: EmployeeAbsence | null = null) => { setEditing(item); setSelected(null); setError(""); setForm({ employeeId, start, end, reason: item?.reason ?? "" }); };
  const pickDay = (employeeId: string, day: string) => {
    if (!canManage) return;
    if (selected?.employeeId === employeeId) openForm(employeeId, selected.day < day ? selected.day : day, selected.day > day ? selected.day : day);
    else setSelected({ employeeId, day });
  };
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!form || !form.reason.trim() || !form.start || !form.end || form.end < form.start) { setError("Вкажіть причину та коректні дати."); return; }
    setSaving(true); setError("");
    try { const saved = editing ? await api.updateEmployeeAbsence(editing.id, form) : await api.createEmployeeAbsence(form); setAbsences((current) => editing ? current.map((item) => item.id === saved.id ? saved : item) : [...current, saved]); closeForm(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Не вдалося зберегти запис."); }
    finally { setSaving(false); }
  }
  async function remove() {
    if (!editing || !window.confirm("Видалити запис відсутності?")) return;
    setSaving(true); setError("");
    try { await api.deleteEmployeeAbsence(editing.id); setAbsences((current) => current.filter((item) => item.id !== editing.id)); closeForm(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Не вдалося видалити запис."); }
    finally { setSaving(false); }
  }
  const dates = mode === "week" ? getWeekDays(anchor) : Array.from({ length: new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0).getDate() }, (_, day) => new Date(anchor.getFullYear(), anchor.getMonth(), day + 1));
  const days = dates.map((date) => localDate(date));
  const start = days[0], end = days[days.length - 1], today = localDate();
  const visible = rows.filter(({ project }) => !project.archivedAt && project.plannedStart && project.plannedEnd && project.plannedStart <= end && project.plannedEnd >= start);
  const label = mode === "week" ? `${formatDate(start)} — ${formatDate(end)}` : new Intl.DateTimeFormat("uk-UA", { month: "long", year: "numeric" }).format(anchor);
  const gridStyle = { "--employee-days": days.length, "--employee-day-width": mode === "week" ? "128px" : "150px" } as CSSProperties;
  function move(amount: number) {
    setAnchor(mode === "week" ? new Date(`${addDays(amount * 7, anchor)}T00:00:00`) : new Date(anchor.getFullYear(), anchor.getMonth() + amount, 1));
  }
  return <section className="page-stack resource-schedule-page">
    <div className="page-heading schedule-heading"><div><p className="eyebrow">ВИРОБНИЦТВО</p><h1>Працівники</h1><p className="page-subtitle">Зайнятість за виробничими планами об’єктів</p></div>
      <div className="employee-schedule-controls"><div className="production-actions"><Button variant={mode === "week" ? "default" : "outline"} aria-pressed={mode === "week"} onClick={() => setMode("week")}>Тиждень</Button><Button variant={mode === "month" ? "default" : "outline"} aria-pressed={mode === "month"} onClick={() => setMode("month")}>Місяць</Button></div>
        <div className="month-controls"><Button variant="outline" size="icon" aria-label="Попередній період" onClick={() => move(-1)}><ChevronLeft /></Button><strong aria-live="polite">{label}</strong><Button variant="outline" size="icon" aria-label="Наступний період" onClick={() => move(1)}><ChevronRight /></Button><Button variant="outline" onClick={() => setAnchor(new Date())}>Сьогодні</Button></div>
      </div>
    </div>
    {error && !form && <p className="form-error" role="alert">{error}</p>}
    {!employees.length ? <div className="empty-state">Працівників виробництва поки немає.</div> : <div className="employee-schedule-scroll" role="region" aria-label={`Зайнятість працівників: ${label}`} tabIndex={0}>
      <div className="employee-schedule-grid" style={gridStyle}>
        <div className="employee-schedule-header employee-schedule-row"><div className="employee-schedule-person">Працівник</div>{dates.map((date, index) => <div key={days[index]} className={`employee-schedule-date ${days[index] === today ? "is-today" : ""} ${date.getDay() === 0 || date.getDay() === 6 ? "is-weekend" : ""}`}><strong>{date.getDate()}</strong><span>{new Intl.DateTimeFormat("uk-UA", { weekday: "short" }).format(date)}</span></div>)}</div>
        {[...employees].sort((a, b) => a.name.localeCompare(b.name, "uk") || a.id.localeCompare(b.id)).map((employee) => {
          const employeeAbsences = absences.filter((item) => item.employeeId === employee.id && item.start <= end && item.end >= start);
          const events = assignProjectCalendarLanes([...visible.filter((row) => row.employeeIds?.includes(employee.id)).map((row) => ({ row, startDate: row.project.plannedStart!, endDate: row.project.plannedEnd! })), ...employeeAbsences.map((item) => ({ absence: item, startDate: item.start, endDate: item.end }))]);
          const laneCount = Math.max(1, ...events.map(({ lane }) => lane + 1));
          return <div key={employee.id} className="employee-schedule-row" style={{ gridTemplateRows: `28px repeat(${laneCount}, minmax(var(--employee-row-height, 122px), auto))` }} aria-label={employee.name}>
            {canManage ? <button type="button" className="employee-schedule-person employee-schedule-person-button" style={{ gridRow: "1 / -1" }} onClick={() => openForm(employee.id)}><strong>{employee.name}</strong><span>{employee.phone || "Телефон не вказано"}</span>{employee.foreman && <span>Бригадир</span>}{!employee.active && <span>Неактивний</span>}</button> : <div className="employee-schedule-person" style={{ gridRow: "1 / -1" }}><strong>{employee.name}</strong><span>{employee.phone || "Телефон не вказано"}</span>{employee.foreman && <span>Бригадир</span>}{!employee.active && <span>Неактивний</span>}</div>}
            {days.map((day, index) => canManage ? <button type="button" key={day} aria-label={`${employee.name}, ${formatDate(day)}${selected?.employeeId === employee.id && selected.day === day ? ", початок вибрано" : ""}`} className={`employee-schedule-day ${day === today ? "is-today" : ""} ${selected?.employeeId === employee.id && selected.day === day ? "is-selected" : ""}`} style={{ gridColumn: index + 2, gridRow: "1 / -1" }} onClick={() => pickDay(employee.id, day)} /> : <div key={day} className={`employee-schedule-day ${day === today ? "is-today" : ""}`} style={{ gridColumn: index + 2, gridRow: "1 / -1" }} />)}
            {!events.length && <span className="employee-schedule-free" style={{ gridColumn: `2 / ${days.length + 2}`, gridRow: 2 }}>Призначень у цьому періоді немає</span>}
            {events.map(({ project: event, lane }) => {
              const { startDate, endDate } = event;
              const first = startDate < start ? 0 : days.indexOf(startDate);
              const last = endDate > end ? days.length - 1 : days.indexOf(endDate);
              if ("absence" in event) return canManage ? <button key={event.absence.id} type="button" className="employee-schedule-event employee-schedule-absence" style={{ gridColumn: `${first + 2} / ${last + 3}`, gridRow: lane + 2 }} onClick={() => openForm(employee.id, event.absence.start, event.absence.end, event.absence)}><strong>{event.absence.reason}</strong><span>{formatDate(startDate)} — {formatDate(endDate)}</span></button> : <div key={event.absence.id} className="employee-schedule-event employee-schedule-absence" style={{ gridColumn: `${first + 2} / ${last + 3}`, gridRow: lane + 2 }}><strong>{event.absence.reason}</strong><span>{formatDate(startDate)} — {formatDate(endDate)}</span></div>;
              const { row } = event;
              return <button key={row.project.id} type="button" className={`employee-schedule-event status-${row.status.toLowerCase().replace("_", "-")}`} style={{ gridColumn: `${first + 2} / ${last + 3}`, gridRow: lane + 2 }} onClick={() => onOpen(row.project.id)}>
                <strong>{row.project.name} · {row.project.confirmedAt ? "100%" : "Попередньо"}</strong><span>Менеджер: {row.managerName}</span><span>Бригада: {row.team.join(", ") || "Не призначена"}</span><span>Автомобілі: {row.vehicles.join(", ") || "Не призначені"}</span><span>{formatDate(startDate)} — {formatDate(endDate)}</span>
              </button>;
            })}
          </div>;
        })}
      </div>
    </div>}
    <Dialog open={Boolean(form)} onOpenChange={(open) => { if (!open && !saving) closeForm(); }}><DialogContent className="modal-content"><DialogHeader><DialogTitle>{editing ? "Редагувати відсутність" : "Відсутність працівника"}</DialogTitle></DialogHeader>{form && <form className="form-stack" onSubmit={(event) => void save(event)}><p>{employees.find((employee) => employee.id === form.employeeId)?.name}</p><div className="field"><label htmlFor="absence-reason">Причина</label><input id="absence-reason" className="form-input" value={form.reason} maxLength={255} required onChange={(event) => setForm({ ...form, reason: event.target.value })} placeholder="Відпустка, лікарняний…" /></div><div className="planning-dates"><div className="field"><label htmlFor="absence-start">Початок</label><DateInput id="absence-start" value={form.start} rangeStart={form.start} rangeEnd={form.end} onValueChange={(value) => setForm({ ...form, start: value })} required /></div><div className="field"><label htmlFor="absence-end">Завершення</label><DateInput id="absence-end" value={form.end} rangeStart={form.start} rangeEnd={form.end} onValueChange={(value) => setForm({ ...form, end: value })} required /></div></div>{error && <p className="form-error" role="alert">{error}</p>}<div className="absence-form-actions"><Button type="button" variant="outline" disabled={saving} onClick={closeForm}>Скасувати</Button>{editing && <Button type="button" variant="destructive" disabled={saving} onClick={() => void remove()}>Видалити</Button>}<Button type="submit" disabled={saving}>{saving ? "Зберігаємо…" : "Зберегти"}</Button></div></form>}</DialogContent></Dialog>
  </section>;
}
