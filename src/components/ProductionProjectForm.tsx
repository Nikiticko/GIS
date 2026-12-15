import { useEffect, useState, type FormEvent } from "react";
import { type ProjectValues, type User, type WorkType, type Project, type GoogleDriveFile } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { DateInput } from "@/components/ui/date-input";
import { displayWorkTypeName } from "@/lib/workType";
import { FileSelection } from "@/components/FileSelection";
import { GoogleDrivePicker } from "@/components/GoogleDrivePicker";

type Values = { name: string; managerId: string; workTypeId: string; address: string; locationUrl: string; volume: string; information: string; desiredStart: string; desiredEnd: string };
export type ConfidentialDraft = { cost: number | null; comment: string | null; files: File[]; driveFiles: GoogleDriveFile[] };
const empty: Values = { name: "", managerId: "", workTypeId: "", address: "", locationUrl: "", volume: "", information: "", desiredStart: "", desiredEnd: "" };
const isMapLink = (value: string) => /^https?:\/\//i.test(value.trim());
const isInject = (name: string | undefined) => name?.trim().toUpperCase() === "INJECT";

export function ProductionProjectForm({ workTypes, managers, isAdmin, initial, initialDates, isManager, editable = true, managerName, workTypeName, formId, showActions = true, onSave, onCancel, onDirtyChange }: {
  workTypes: WorkType[]; managers: User[]; isAdmin: boolean; initial?: Project; isManager?: boolean;
  editable?: boolean; managerName?: string; workTypeName?: string; formId?: string; showActions?: boolean;
  initialDates?: { desiredStart: string; desiredEnd: string };
  onSave: (values: ProjectValues, files: File[], confidential?: ConfidentialDraft, driveFiles?: GoogleDriveFile[], driveRequestId?: string) => Promise<void>; onCancel?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const initialIsInject = Boolean(initial && isInject(workTypes.find((type) => type.id === initial.workTypeId)?.name ?? workTypeName));
  const initialValues = initial ? { name: initial.name, managerId: initial.managerId, workTypeId: initial.workTypeId, address: initial.address, locationUrl: isMapLink(initial.locationUrl ?? "") ? initial.locationUrl! : "", volume: initial.volume ?? "", information: initial.information ?? "", desiredStart: initialIsInject ? initial.plannedStart ?? "" : initial.desiredStart ?? "", desiredEnd: initialIsInject ? initial.plannedEnd ?? "" : initial.desiredEnd ?? "" } : { ...empty, ...initialDates };
  const [values, setValues] = useState<Values>(initialValues);
  const inject = isInject(workTypes.find((type) => type.id === values.workTypeId)?.name ?? (values.workTypeId === initial?.workTypeId ? workTypeName : undefined));
  const managerPlannedNormal = Boolean(initial?.plannedStart && isManager && !initialIsInject);
  const restricted = managerPlannedNormal && !inject;
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [driveFiles, setDriveFiles] = useState<GoogleDriveFile[]>([]);
  const [googlePicker, setGooglePicker] = useState<"regular" | "confidential" | null>(null);
  const [confidentialCost, setConfidentialCost] = useState("");
  const [confidentialComment, setConfidentialComment] = useState("");
  const [confidentialFiles, setConfidentialFiles] = useState<File[]>([]);
  const [confidentialDriveFiles, setConfidentialDriveFiles] = useState<GoogleDriveFile[]>([]);
  const [driveRequestId] = useState(() => crypto.randomUUID());
  useEffect(() => {
    onDirtyChange?.(JSON.stringify(values) !== JSON.stringify(initialValues) || files.length > 0 || driveFiles.length > 0 || confidentialCost !== "" || confidentialComment !== "" || confidentialFiles.length > 0 || confidentialDriveFiles.length > 0);
  }, [confidentialComment, confidentialCost, confidentialFiles.length, confidentialDriveFiles.length, files.length, driveFiles.length, onDirtyChange, values]);
  const change = (key: keyof Values, value: string) => setValues((current) => ({ ...current, [key]: value }));
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!values.address.trim()) { setError("Вкажіть адресу об’єкта."); return; }
    if ((inject || !initial || initial.desiredStart || initial.desiredEnd) && (!values.desiredStart || !values.desiredEnd)) { setError(inject ? "Вкажіть обидві планові дати." : "Вкажіть обидві бажані дати."); return; }
    if (Boolean(values.desiredStart) !== Boolean(values.desiredEnd) || (values.desiredStart && values.desiredEnd < values.desiredStart)) { setError("Вкажіть обидві бажані дати в правильному порядку."); return; }
    const confidentialCostValue = confidentialCost.trim() ? Number(confidentialCost) : null;
    if (confidentialCostValue !== null && (!Number.isFinite(confidentialCostValue) || confidentialCostValue < 0 || confidentialCostValue > 999999999999.99)) { setError("Вкажіть коректну вартість робіт."); return; }
    setSaving(true); setError("");
    try {
      await onSave({ name: values.name.trim(), workTypeId: values.workTypeId, ...(isAdmin ? { managerId: values.managerId } : {}), address: values.address.trim(), locationUrl: values.locationUrl.trim() || null, volume: values.volume.trim() || null, information: values.information.trim() || null, desiredStart: values.desiredStart || null, desiredEnd: values.desiredEnd || null }, files, !initial && isManager ? { cost: confidentialCostValue, comment: confidentialComment.trim() || null, files: confidentialFiles, driveFiles: confidentialDriveFiles } : undefined, driveFiles, driveRequestId);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не вдалося зберегти об’єкт.");
    } finally { setSaving(false); }
  }
  return <form id={formId} className={`form-stack${initial ? " project-form-existing" : ""}${!editable ? " project-form-readonly" : ""}`} onSubmit={submit}>
    <div className="field"><Label htmlFor="project-name">Назва об’єкта</Label><Input id="project-name" value={values.name} disabled={!editable} onChange={(event) => change("name", event.target.value)} required /></div>
    {isAdmin && editable ? <div className="field"><Label htmlFor="project-manager">Відповідальний менеджер</Label><select id="project-manager" className="form-select" value={values.managerId} onChange={(event) => change("managerId", event.target.value)} required><option value="">Оберіть менеджера</option>{managers.filter((manager) => (manager.active && manager.role === "MANAGER") || manager.id === initial?.managerId).map((manager) => <option key={manager.id} value={manager.id}>{manager.name}</option>)}</select></div> : initial && <div className="field"><Label htmlFor="project-manager-name">Відповідальний менеджер</Label><Input id="project-manager-name" value={managerName || "Не вказано"} disabled /></div>}
    <div className="field"><Label htmlFor="project-work-type">Тип робіт</Label><select id="project-work-type" className="form-select" value={values.workTypeId} disabled={!editable} onChange={(event) => change("workTypeId", event.target.value)} required><option value="">Оберіть тип робіт</option>{initial && !workTypes.some((type) => type.id === initial.workTypeId) && <option value={initial.workTypeId}>{workTypeName ? displayWorkTypeName(workTypeName) : "Поточний тип робіт"}</option>}{workTypes.filter((type) => (type.active || type.id === initial?.workTypeId) && (!managerPlannedNormal || type.id === initial?.workTypeId || isInject(type.name))).map((type) => <option key={type.id} value={type.id}>{displayWorkTypeName(type.name)}</option>)}</select></div>
    <div className="field"><Label htmlFor="project-address">Адреса</Label><Input id="project-address" value={values.address} disabled={!editable} onChange={(event) => change("address", event.target.value)} required /></div>
    <div className="field"><Label htmlFor="project-location-url">Локація (необов’язково)</Label><div className="location-url-row"><Input id="project-location-url" type="url" inputMode="url" placeholder="Вставте посилання з Google Maps або іншої мапи" value={values.locationUrl} disabled={!editable} onChange={(event) => change("locationUrl", event.target.value)} />{isMapLink(values.locationUrl) && <Button type="button" variant="outline" onClick={() => window.open(values.locationUrl.trim(), "_blank", "noopener,noreferrer")}>Відкрити</Button>}</div></div>
    <div className="field"><Label htmlFor="project-volume">Обсяг робіт</Label><Input id="project-volume" required={!initial || Boolean(initial.volume)} value={values.volume} disabled={!editable} onChange={(event) => change("volume", event.target.value)} /></div>
    <div className="planning-dates"><div className="field"><Label htmlFor="desired-start">{inject ? "Плановий початок" : "Бажаний початок"}</Label><DateInput id="desired-start" required={inject || !initial || Boolean(initial.desiredStart)} disabled={!editable || restricted} value={values.desiredStart} rangeStart={values.desiredStart} rangeEnd={values.desiredEnd} onValueChange={(value) => change("desiredStart", value)} /></div><span className="date-arrow">—</span><div className="field"><Label htmlFor="desired-end">{inject ? "Планове завершення" : "Бажане завершення"}</Label><DateInput id="desired-end" required={inject || !initial || Boolean(initial.desiredEnd)} disabled={!editable || restricted} value={values.desiredEnd} rangeStart={values.desiredStart} rangeEnd={values.desiredEnd} onValueChange={(value) => change("desiredEnd", value)} /></div></div>
    <div className="field"><Label htmlFor="project-info">Коментар (необов’язково)</Label><Textarea id="project-info" value={values.information} disabled={!editable} onChange={(event) => change("information", event.target.value)} rows={3} /></div>
    {!initial && <div className="field"><Label htmlFor="project-files">Вкладення (необов’язково)</Label><FileSelection id="project-files" files={files} disabled={saving} onChange={setFiles} onGoogleClick={() => setGooglePicker("regular")} />{driveFiles.map((file) => <div className="google-import-row" key={file.id}><span>{file.name} · Google Drive</span><Button type="button" variant="outline" size="sm" onClick={() => setDriveFiles((current) => current.filter((item) => item.id !== file.id))}>Прибрати</Button></div>)}</div>}
    {!initial && isManager && <section className="confidential-section"><div className="confidential-divider"><span>Конфіденційна інформація</span></div><div className="form-stack"><div className="field"><Label htmlFor="project-confidential-cost">Вартість робіт (грн)</Label><Input id="project-confidential-cost" type="number" min="0" max="999999999999.99" step="0.01" value={confidentialCost} placeholder="Не вказано" disabled={saving} onChange={(event) => setConfidentialCost(event.target.value)} /></div><div className="field"><Label htmlFor="project-confidential-comment">Коментар</Label><Textarea id="project-confidential-comment" value={confidentialComment} maxLength={10000} placeholder="Не вказано" disabled={saving} onChange={(event) => setConfidentialComment(event.target.value)} /></div><div className="field"><Label htmlFor="project-confidential-files">Вкладення (необов’язково)</Label><FileSelection id="project-confidential-files" files={confidentialFiles} disabled={saving} onChange={setConfidentialFiles} onGoogleClick={() => setGooglePicker("confidential")} />{confidentialDriveFiles.map((file) => <div className="google-import-row" key={file.id}><span>{file.name} · Google Drive</span><Button type="button" variant="outline" size="sm" onClick={() => setConfidentialDriveFiles((current) => current.filter((item) => item.id !== file.id))}>Прибрати</Button></div>)}</div></div></section>}
    <GoogleDrivePicker open={googlePicker !== null} onClose={() => setGooglePicker(null)} onSelect={(selected) => { const add = (current: GoogleDriveFile[]) => [...current, ...selected.filter((file) => !current.some((item) => item.id === file.id))]; if (googlePicker === "confidential") setConfidentialDriveFiles(add); else setDriveFiles(add); }} />
    {error && <p className="form-error" role="alert">{error}</p>}
    {editable && showActions && <div className="modal-footer">{onCancel && <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>Скасувати</Button>}<Button type="submit" className="primary-shadcn" disabled={saving}>{saving ? "Зберігаємо…" : (initial ? "Зберегти зміни" : "Створити об’єкт")}</Button></div>}
  </form>;
}
