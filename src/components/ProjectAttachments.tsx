import { useRef, useState } from "react";
import { Check, File, FileArchive, FileImage, FileText, Pencil, Trash2, Upload, X } from "lucide-react";
import { type Attachment } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

function fileIcon(contentType: string) {
  if (contentType.startsWith("image/")) return FileImage;
  if (contentType === "application/pdf" || contentType.startsWith("text/")) return FileText;
  if (contentType.includes("zip") || contentType.includes("archive") || contentType.includes("compressed")) return FileArchive;
  return File;
}

function fileCount(count: number) {
  const lastTwo = count % 100, last = count % 10;
  const word = lastTwo >= 11 && lastTwo <= 14 ? "файлів" : last === 1 ? "файл" : last >= 2 && last <= 4 ? "файли" : "файлів";
  return `${count} ${word}`;
}

export function ProjectAttachments({ attachments, projectId, canAdd, canDelete, busy, attachmentUrl, onUpload, onRename, onDelete }: {
  attachments: Attachment[];
  projectId: string;
  canAdd: boolean;
  canDelete: (attachment: Attachment) => boolean;
  busy: boolean;
  attachmentUrl: (projectId: string, attachmentId: string) => string;
  onUpload: (files: File[]) => Promise<void>;
  onRename: (attachment: Attachment, name: string) => Promise<void>;
  onDelete: (attachment: Attachment) => Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  return <section className="attachments-section">
    <div className="attachments-heading">
      <div><strong>Вкладення</strong><span>{attachments.length ? fileCount(attachments.length) : "Файлів немає"}</span></div>
      {canAdd && <><Input ref={input} className="attachments-input" type="file" multiple disabled={busy} onChange={(event) => {
        const files = Array.from(event.target.files ?? []);
        event.target.value = "";
        if (files.length) void onUpload(files);
      }} /><Button type="button" variant="outline" disabled={busy} onClick={() => input.current?.click()}><Upload data-icon="inline-start" />{busy ? "Завантаження…" : "Додати файли"}</Button></>}
    </div>
    {attachments.length ? <div className="attachments-list">{attachments.map((attachment) => <AttachmentTile key={attachment.id} attachment={attachment} url={attachmentUrl(projectId, attachment.id)} editable={canDelete(attachment)} busy={busy} onRename={onRename} onDelete={onDelete} />)}</div> : <div className="attachments-empty"><File /><span>До об’єкта ще не додано файлів.</span></div>}
  </section>;
}

function AttachmentTile({ attachment, url, editable, busy, onRename, onDelete }: { attachment: Attachment; url: string; editable: boolean; busy: boolean; onRename: (attachment: Attachment, name: string) => Promise<void>; onDelete: (attachment: Attachment) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(attachment.name);
  const Icon = fileIcon(attachment.contentType);
  const save = () => {
    const next = name.trim();
    if (!next || next === attachment.name) { setName(attachment.name); setEditing(false); return; }
    void onRename(attachment, next).then(() => setEditing(false));
  };
  return <article className="attachment-item">
    <a className="attachment-preview" href={url} aria-label={`Відкрити ${attachment.name}`} title="Відкрити у цій вкладці">
      <div className="attachment-media">{attachment.contentType.startsWith("image/") ? <img src={url} alt="" loading="lazy" /> : attachment.contentType === "application/pdf" ? <iframe src={`${url}#toolbar=0&navpanes=0`} title={`Попередній перегляд ${attachment.name}`} tabIndex={-1} /> : <Icon />}</div>
    </a>
    {!editing && (editable ? <button className="attachment-name" type="button" disabled={busy} title="Перейменувати" onClick={() => setEditing(true)}>{attachment.name}</button> : <strong className="attachment-name" title={attachment.name}>{attachment.name}</strong>)}
    {editable && !editing && <div className="attachment-actions"><Button type="button" variant="secondary" size="icon-xs" disabled={busy} aria-label={`Перейменувати ${attachment.name}`} title="Перейменувати" onClick={() => setEditing(true)}><Pencil /></Button><Button type="button" variant="destructive" size="icon-xs" disabled={busy} aria-label={`Видалити ${attachment.name}`} title="Видалити" onClick={() => { if (window.confirm(`Видалити файл «${attachment.name}»?`)) void onDelete(attachment); }}><Trash2 /></Button></div>}
    {editing && <div className="attachment-rename"><Input aria-label={`Нова назва для ${attachment.name}`} value={name} maxLength={255} autoFocus onChange={(event) => setName(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); save(); } else if (event.key === "Escape") { setName(attachment.name); setEditing(false); } }} /><Button type="button" variant="secondary" size="icon-xs" disabled={busy || !name.trim()} aria-label="Зберегти назву" onClick={save}><Check /></Button><Button type="button" variant="ghost" size="icon-xs" disabled={busy} aria-label="Скасувати перейменування" onClick={() => { setName(attachment.name); setEditing(false); }}><X /></Button></div>}
  </article>;
}
