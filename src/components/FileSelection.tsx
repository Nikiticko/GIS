import { useEffect, useMemo, useRef, useState } from "react";
import { Check, File as FileIcon, FileImage, FileText, Pencil, Trash2, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function FileSelection({ id, files, disabled, onChange, showPicker = true }: { id: string; files: File[]; disabled?: boolean; onChange: (files: File[]) => void; showPicker?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return <div className="pending-files">
    {showPicker && <><Input ref={input} id={id} className="attachments-input" type="file" multiple disabled={disabled} onChange={(event) => {
      const selected = Array.from(event.target.files ?? []);
      event.target.value = "";
      if (selected.length) onChange([...files, ...selected]);
    }} /><Button type="button" variant="outline" disabled={disabled} onClick={() => input.current?.click()}><Upload data-icon="inline-start" />Обрати файли</Button></>}
    {files.length ? <div className="pending-files-list">{files.map((file, index) => <PendingFileTile key={`${file.name}-${file.size}-${file.lastModified}-${index}`} file={file} disabled={disabled} onRename={(name) => onChange(files.map((item, fileIndex) => fileIndex === index ? new File([item], name, { type: item.type, lastModified: item.lastModified }) : item))} onRemove={() => onChange(files.filter((_, fileIndex) => fileIndex !== index))} />)}</div> : showPicker ? <span>Файли не вибрано</span> : null}
  </div>;
}

function PendingFileTile({ file, disabled, onRename, onRemove }: { file: File; disabled?: boolean; onRename: (name: string) => void; onRemove: () => void }) {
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
    <a className="attachment-preview" href={previewUrl} target="_blank" rel="noreferrer" aria-label={`Переглянути ${file.name}`} title="Відкрити попередній перегляд">
      <div className="attachment-media">{file.type.startsWith("image/") ? <img src={previewUrl} alt="" /> : file.type === "application/pdf" ? <iframe src={`${previewUrl}#toolbar=0&navpanes=0`} title={`Попередній перегляд ${file.name}`} tabIndex={-1} /> : <Icon />}</div>
    </a>
    {!editing && <button className="attachment-name" type="button" disabled={disabled} title="Перейменувати" onClick={() => setEditing(true)}>{file.name}</button>}
    {!editing && <div className="attachment-actions"><Button type="button" variant="secondary" size="icon-xs" disabled={disabled} aria-label={`Перейменувати ${file.name}`} title="Перейменувати" onClick={() => setEditing(true)}><Pencil /></Button><Button type="button" variant="destructive" size="icon-xs" disabled={disabled} aria-label={`Прибрати ${file.name}`} title="Прибрати" onClick={onRemove}><Trash2 /></Button></div>}
    {editing && <div className="attachment-rename"><Input aria-label={`Нова назва для ${file.name}`} value={name} maxLength={255} autoFocus onChange={(event) => setName(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); save(); } else if (event.key === "Escape") { setName(file.name); setEditing(false); } }} /><Button type="button" variant="secondary" size="icon-xs" disabled={disabled || !name.trim()} aria-label="Зберегти назву" onClick={save}><Check /></Button><Button type="button" variant="ghost" size="icon-xs" disabled={disabled} aria-label="Скасувати перейменування" onClick={() => { setName(file.name); setEditing(false); }}><X /></Button></div>}
  </article>;
}
