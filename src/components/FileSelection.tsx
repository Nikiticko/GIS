import { useEffect, useMemo, useRef, useState } from "react";
import { Check, File as FileIcon, FileImage, FileText, Pencil, Trash2, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function FileSelection({ id, files, fileIds, disabled, onChange, onPreview, showPicker = true, onGoogleClick }: { id: string; files: File[]; fileIds?: string[]; disabled?: boolean; onChange: (files: File[], fileIds?: string[]) => void; onPreview?: (index: number) => void; showPicker?: boolean; onGoogleClick?: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  return <div className="pending-files">
    {showPicker && <><Input ref={input} id={id} className="attachments-input" type="file" multiple disabled={disabled} onChange={(event) => {
      const selected = Array.from(event.target.files ?? []);
      event.target.value = "";
      if (selected.length) onChange([...files, ...selected], fileIds ? [...fileIds, ...selected.map(() => crypto.randomUUID())] : undefined);
    }} /><Button type="button" variant="outline" disabled={disabled} onClick={() => input.current?.click()}><Upload data-icon="inline-start" />{onGoogleClick ? "З пристрою" : "Обрати файли"}</Button>{onGoogleClick && <Button type="button" variant="outline" disabled={disabled} onClick={onGoogleClick}>Google Drive</Button>}</>}
    {files.length ? <div className="pending-files-list">{files.map((file, index) => <PendingFileTile key={fileIds?.[index] ?? `${file.name}-${file.size}-${file.lastModified}-${index}`} file={file} disabled={disabled} onPreview={onPreview ? () => onPreview(index) : undefined} onRename={(name) => onChange(files.map((item, fileIndex) => fileIndex === index ? new File([item], name, { type: item.type, lastModified: item.lastModified }) : item), fileIds)} onRemove={() => onChange(files.filter((_, fileIndex) => fileIndex !== index), fileIds?.filter((_, fileIndex) => fileIndex !== index))} />)}</div> : showPicker ? <span>Файли не вибрано</span> : null}
  </div>;
}

function PendingFileTile({ file, disabled, onPreview, onRename, onRemove }: { file: File; disabled?: boolean; onPreview?: () => void; onRename: (name: string) => void; onRemove: () => void }) {
  const previewUrl = useMemo(() => URL.createObjectURL(file), [file]);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(file.name);
  useEffect(() => () => URL.revokeObjectURL(previewUrl), [previewUrl]);
  const Icon = file.type.startsWith("image/") ? FileImage : file.type === "application/pdf" || file.type.startsWith("text/") ? FileText : FileIcon;
  const save = () => {
    const next = name.trim();
    if (!next || next === file.name) { setName(file.name); setEditing(false); return; }
    onRename(next); setEditing(false);
  };
  return <article className="attachment-item pending-attachment-item">
    <a className="attachment-preview" href={previewUrl} target="_blank" rel="noreferrer" aria-label={`Переглянути ${file.name}`} title="Відкрити попередній перегляд" onClick={onPreview ? (event) => { event.preventDefault(); onPreview(); } : undefined}>
      <div className="attachment-media">{file.type.startsWith("image/") ? <img src={previewUrl} alt="" /> : <Icon />}</div>
    </a>
    {!editing && <button className="attachment-name" type="button" disabled={disabled} title="Перейменувати" onClick={() => setEditing(true)}>{file.name}</button>}
    {!editing && <div className="attachment-actions"><Button type="button" variant="secondary" size="icon-xs" disabled={disabled} aria-label={`Перейменувати ${file.name}`} title="Перейменувати" onClick={() => setEditing(true)}><Pencil /></Button><Button type="button" variant="destructive" size="icon-xs" disabled={disabled} aria-label={`Прибрати ${file.name}`} title="Прибрати" onClick={onRemove}><Trash2 /></Button></div>}
    {editing && <div className="attachment-rename"><Input aria-label={`Нова назва для ${file.name}`} value={name} maxLength={255} autoFocus onChange={(event) => setName(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); save(); } else if (event.key === "Escape") { setName(file.name); setEditing(false); } }} /><Button type="button" variant="secondary" size="icon-xs" disabled={disabled || !name.trim()} aria-label="Зберегти назву" onClick={save}><Check /></Button><Button type="button" variant="ghost" size="icon-xs" disabled={disabled} aria-label="Скасувати перейменування" onClick={() => { setName(file.name); setEditing(false); }}><X /></Button></div>}
  </article>;
}
