import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, File, FileArchive, FileImage, FileText, Pencil, Trash2, Upload, X } from "lucide-react";
import { type Attachment } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FileSelection } from "@/components/FileSelection";
import { PdfThumbnail } from "@/components/PdfThumbnail";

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

function canPreview(contentType: string) {
  return contentType.startsWith("image/") || contentType.startsWith("video/") || contentType.startsWith("audio/") || contentType.startsWith("text/") || contentType === "application/pdf";
}

export function ProjectAttachments({ attachments, projectId, canAdd, canDelete, canRename = true, busy, attachmentUrl, onUpload, onRename, onDelete, title = "Вкладення", emptyText = "До об’єкта ще не додано файлів.", pendingFiles, onPendingFilesChange, pendingDeleteIds, onPendingDeleteChange }: {
  attachments: Attachment[];
  projectId: string;
  canAdd: boolean;
  canDelete: (attachment: Attachment) => boolean;
  canRename?: boolean;
  busy: boolean;
  attachmentUrl: (projectId: string, attachmentId: string) => string;
  onUpload: (files: File[]) => Promise<void>;
  onRename: (attachment: Attachment, name: string) => Promise<void>;
  onDelete: (attachment: Attachment) => Promise<void>;
  title?: string;
  emptyText?: string;
  pendingFiles?: File[];
  onPendingFilesChange?: (files: File[]) => void;
  pendingDeleteIds?: string[];
  onPendingDeleteChange?: (ids: string[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<Attachment | null>(null);
  useEffect(() => {
    if (!preview) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setPreview(null); };
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", close);
    return () => { document.body.style.overflow = overflow; window.removeEventListener("keydown", close); };
  }, [preview]);
  const previewUrl = preview ? attachmentUrl(projectId, preview.id) : "";
  const visibleAttachments = pendingDeleteIds ? attachments.filter((attachment) => !pendingDeleteIds.includes(attachment.id)) : attachments;
  const visibleFileCount = visibleAttachments.length + (pendingFiles?.length ?? 0);
  return <section className="attachments-section">
    <div className="attachments-heading">
      <div><strong>{title}</strong><span>{visibleFileCount ? fileCount(visibleFileCount) : "Файлів немає"}</span></div>
      {canAdd && <><Input ref={input} className="attachments-input" type="file" multiple disabled={busy} onChange={(event) => {
        const files = Array.from(event.target.files ?? []);
        event.target.value = "";
        if (files.length) {
          if (pendingFiles && onPendingFilesChange) onPendingFilesChange([...pendingFiles, ...files]);
          else void onUpload(files);
        }
      }} /><Button type="button" variant="outline" disabled={busy} onClick={() => input.current?.click()}><Upload data-icon="inline-start" />{busy ? "Завантаження…" : "Додати файли"}</Button></>}
    </div>
    {visibleAttachments.length ? <div className="attachments-list">{visibleAttachments.map((attachment) => <AttachmentTile key={attachment.id} attachment={attachment} url={attachmentUrl(projectId, attachment.id)} editable={canDelete(attachment)} renameable={canRename && canDelete(attachment)} busy={busy} onPreview={() => setPreview(attachment)} onRename={onRename} onDelete={onPendingDeleteChange ? async (file) => onPendingDeleteChange([...pendingDeleteIds ?? [], file.id]) : onDelete} />)}</div> : pendingFiles?.length ? null : <div className="attachments-empty"><File /><span>{emptyText}</span></div>}
    {pendingFiles && onPendingFilesChange && <FileSelection id={`pending-attachments-${projectId}`} files={pendingFiles} disabled={busy} onChange={onPendingFilesChange} showPicker={false} />}
    {preview && createPortal(<div className="attachment-viewer" role="dialog" aria-modal="true" aria-label={`Перегляд ${preview.name}`} onClick={() => setPreview(null)}>
      <div className="attachment-viewer-panel" onClick={(event) => event.stopPropagation()}>
        <header><strong title={preview.name}>{preview.name}</strong><Button type="button" variant="secondary" size="icon" aria-label="Закрити перегляд" title="Закрити" onClick={() => setPreview(null)}><X /></Button></header>
        <div className="attachment-viewer-content">{preview.contentType.startsWith("image/") ? <img src={previewUrl} alt={preview.name} /> : preview.contentType.startsWith("video/") ? <video src={previewUrl} controls autoPlay playsInline /> : preview.contentType.startsWith("audio/") ? <audio src={previewUrl} controls autoPlay /> : <iframe src={previewUrl} title={preview.name} />}</div>
      </div>
    </div>, document.body)}
  </section>;
}

function AttachmentTile({ attachment, url, editable, renameable, busy, onPreview, onRename, onDelete }: { attachment: Attachment; url: string; editable: boolean; renameable: boolean; busy: boolean; onPreview: () => void; onRename: (attachment: Attachment, name: string) => Promise<void>; onDelete: (attachment: Attachment) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(attachment.name);
  const Icon = fileIcon(attachment.contentType);
  const save = () => {
    const next = name.trim();
    if (!next || next === attachment.name) { setName(attachment.name); setEditing(false); return; }
    void onRename(attachment, next).then(() => setEditing(false));
  };
  return <article className="attachment-item">
    <a className="attachment-preview" href={url} aria-label={`Відкрити ${attachment.name}`} title="Відкрити файл" onClick={(event) => { if (canPreview(attachment.contentType)) { event.preventDefault(); onPreview(); } }}>
      <div className="attachment-media">{attachment.contentType.startsWith("image/") ? <img src={`${url}/thumbnail`} alt="" loading="lazy" /> : attachment.contentType === "application/pdf" ? <PdfThumbnail url={url} /> : <Icon />}</div>
    </a>
    {!editing && (renameable ? <button className="attachment-name" type="button" disabled={busy} title="Перейменувати" onClick={() => setEditing(true)}>{attachment.name}</button> : <strong className="attachment-name" title={attachment.name}>{attachment.name}</strong>)}
    {editable && !editing && <div className="attachment-actions">{renameable && <Button type="button" variant="secondary" size="icon-xs" disabled={busy} aria-label={`Перейменувати ${attachment.name}`} title="Перейменувати" onClick={() => setEditing(true)}><Pencil /></Button>}<Button type="button" variant="destructive" size="icon-xs" disabled={busy} aria-label={`Видалити ${attachment.name}`} title="Видалити" onClick={() => { if (window.confirm(`Видалити файл «${attachment.name}»?`)) void onDelete(attachment); }}><Trash2 /></Button></div>}
    {editing && <div className="attachment-rename"><Input aria-label={`Нова назва для ${attachment.name}`} value={name} maxLength={255} autoFocus onChange={(event) => setName(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); save(); } else if (event.key === "Escape") { setName(attachment.name); setEditing(false); } }} /><Button type="button" variant="secondary" size="icon-xs" disabled={busy || !name.trim()} aria-label="Зберегти назву" onClick={save}><Check /></Button><Button type="button" variant="ghost" size="icon-xs" disabled={busy} aria-label="Скасувати перейменування" onClick={() => { setName(attachment.name); setEditing(false); }}><X /></Button></div>}
  </article>;
}
