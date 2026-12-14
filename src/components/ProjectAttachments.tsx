import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronLeft, ChevronRight, Download, Ellipsis, File, FileArchive, FileImage, FileText, Pencil, Trash2, Upload, X } from "lucide-react";
import { type Attachment, type GoogleDriveFile } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FileSelection } from "@/components/FileSelection";
import { PdfViewer } from "@/components/PdfViewer";
import { canUseNativeDownload, downloadFile } from "@/lib/download";
import { GoogleDrivePicker } from "@/components/GoogleDrivePicker";

type PreviewItem = { id: string; name: string; contentType: string; url: string; thumbnailUrl: string; saved: boolean };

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

export function ProjectAttachments({ attachments, projectId, canAdd, canDelete, canRename = true, busy, attachmentUrl, archiveUrl, onUpload, onRename, onDelete, title = "Вкладення", emptyText = "До об’єкта ще не додано файлів.", pendingFiles, onPendingFilesChange, pendingGoogleFiles, onPendingGoogleChange, pendingDeleteIds, onPendingDeleteChange, activeAttachmentId, onOpenAttachment, onReplaceAttachment, onCloseAttachment }: {
  attachments: Attachment[];
  projectId: string;
  canAdd: boolean;
  canDelete: (attachment: Attachment) => boolean;
  canRename?: boolean;
  busy: boolean;
  attachmentUrl: (projectId: string, attachmentId: string) => string;
  archiveUrl: (projectId: string) => string;
  onUpload: (files: File[]) => Promise<void>;
  onRename: (attachment: Attachment, name: string) => Promise<void>;
  onDelete: (attachment: Attachment) => Promise<void>;
  title?: string;
  emptyText?: string;
  pendingFiles?: { id: string; file: File }[];
  onPendingFilesChange?: (files: { id: string; file: File }[]) => void;
  pendingGoogleFiles?: GoogleDriveFile[];
  onPendingGoogleChange?: (files: GoogleDriveFile[]) => void;
  pendingDeleteIds?: string[];
  onPendingDeleteChange?: (ids: string[]) => void;
  activeAttachmentId?: string | null;
  onOpenAttachment?: (attachmentId: string) => void;
  onReplaceAttachment?: (attachmentId: string) => void;
  onCloseAttachment?: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [preparing, setPreparing] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const [googleOpen, setGoogleOpen] = useState(false);
  const touchStart = useRef<number | null>(null);
  const visibleAttachments = useMemo(() => pendingDeleteIds ? attachments.filter((attachment) => !pendingDeleteIds.includes(attachment.id)) : attachments, [attachments, pendingDeleteIds]);
  const previewItems = useMemo<PreviewItem[]>(() => [
    ...visibleAttachments.map((attachment) => { const url = attachmentUrl(projectId, attachment.id); return { id: attachment.id, name: attachment.name, contentType: attachment.contentType, url, thumbnailUrl: `${url}/thumbnail`, saved: true }; }),
    ...(pendingFiles ?? []).map(({ id, file }) => { const url = URL.createObjectURL(file); return { id, name: file.name, contentType: file.type, url, thumbnailUrl: url, saved: false }; }),
  ], [visibleAttachments, pendingFiles, attachmentUrl, projectId]);
  useEffect(() => () => { for (const item of previewItems) if (!item.saved) URL.revokeObjectURL(item.url); }, [previewItems]);
  const previewIndex = activeAttachmentId ? previewItems.findIndex((item) => item.id === activeAttachmentId) : -1;
  const preview = previewIndex >= 0 ? previewItems[previewIndex] : null;
  const closePreview = () => onCloseAttachment?.();
  const movePreview = (amount: number) => {
    if (previewIndex < 0 || !previewItems.length) return;
    onReplaceAttachment?.(previewItems[(previewIndex + amount + previewItems.length) % previewItems.length].id);
  };
  useEffect(() => {
    if (!preview) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closePreview(); }
      else if (event.key === "ArrowLeft") movePreview(-1);
      else if (event.key === "ArrowRight") movePreview(1);
    };
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", keydown, true);
    return () => { document.body.style.overflow = overflow; window.removeEventListener("keydown", keydown, true); };
  }, [preview, previewItems.length]);
  const previewUrl = preview?.url ?? "";
  useEffect(() => {
    if (!preview || previewIndex < 0 || previewItems.length < 2) return;
    const controllers: AbortController[] = [];
    for (const offset of [-1, 1]) {
      const item = previewItems[(previewIndex + offset + previewItems.length) % previewItems.length];
      if (!item.saved || !item.contentType.startsWith("image/")) continue;
      const controller = new AbortController(); controllers.push(controller);
      void fetch(`${item.url}/preview`, { credentials: "same-origin", signal: controller.signal }).catch(() => undefined);
    }
    return () => controllers.forEach((controller) => controller.abort());
  }, [preview?.id, previewIndex, previewItems]);
  const visibleFileCount = visibleAttachments.length + (pendingFiles?.length ?? 0) + (pendingGoogleFiles?.length ?? 0);
  const downloadAll = async () => {
    setPreparing(true); setDownloadError("");
    const url = archiveUrl(projectId);
    try {
      if (!canUseNativeDownload()) {
        const response = await fetch(`${url}?check=1`, { credentials: "same-origin" });
        if (!response.ok) { const data = await response.json().catch(() => ({})) as { error?: string }; throw new Error(data.error || "Не вдалося підготувати архів."); }
      }
      // Telegram's native downloadFile handles individual attachment responses,
      // but fails on the ZIP endpoint's chunked streaming response (no Content-Length).
      // Opening it in the authenticated WebView lets the browser stream the archive.
      if (window.Telegram?.WebApp.initData) {
        const link = document.createElement("a");
        link.href = new URL(url, window.location.origin).href;
        link.target = "_blank";
        link.rel = "noopener";
        document.body.append(link); link.click(); link.remove();
      } else downloadFile(url, `${title}.zip`);
    } catch (error) { setDownloadError(error instanceof Error ? error.message : "Не вдалося підготувати архів."); }
    finally { setPreparing(false); }
  };
  return <section className="attachments-section">
    <div className="attachments-heading">
      <div><strong>{title}</strong><span>{visibleFileCount ? fileCount(visibleFileCount) : "Файлів немає"}</span></div>
      <div className="attachments-heading-actions">{visibleAttachments.length >= 2 && <Button type="button" variant="outline" disabled={busy || preparing} onClick={downloadAll}><Download data-icon="inline-start" />{preparing ? "Готуємо архів…" : "Завантажити всі"}</Button>}{canAdd && <><Input ref={input} className="attachments-input" type="file" multiple disabled={busy} onChange={(event) => {
        const files = Array.from(event.target.files ?? []);
        event.target.value = "";
        if (files.length) {
          if (pendingFiles && onPendingFilesChange) onPendingFilesChange([...pendingFiles, ...files.map((file) => ({ id: crypto.randomUUID(), file }))]);
          else void onUpload(files);
        }
      }} /><Button type="button" variant="outline" disabled={busy} onClick={() => input.current?.click()}><Upload data-icon="inline-start" />З пристрою</Button>{onPendingGoogleChange && <Button type="button" variant="outline" disabled={busy} onClick={() => setGoogleOpen(true)}>Google Drive</Button>}</>}</div>
    </div>
    {visibleAttachments.length ? <div className={`attachments-list${visibleAttachments.length > 9 ? " attachments-list-scroll" : ""}`}>{visibleAttachments.map((attachment) => <AttachmentTile key={attachment.id} attachment={attachment} url={attachmentUrl(projectId, attachment.id)} editable={canDelete(attachment)} renameable={canRename && canDelete(attachment)} busy={busy} onPreview={() => onOpenAttachment?.(attachment.id)} onRename={onRename} onDelete={onPendingDeleteChange ? async (file) => onPendingDeleteChange([...pendingDeleteIds ?? [], file.id]) : onDelete} />)}</div> : pendingFiles?.length || pendingGoogleFiles?.length ? null : <div className="attachments-empty"><File /><span>{emptyText}</span></div>}
    {pendingFiles && onPendingFilesChange && <FileSelection id={`pending-attachments-${projectId}`} files={pendingFiles.map((item) => item.file)} fileIds={pendingFiles.map((item) => item.id)} disabled={busy} onChange={(files, ids) => { if (activeAttachmentId && pendingFiles.some((item) => item.id === activeAttachmentId) && !ids?.includes(activeAttachmentId)) onCloseAttachment?.(); onPendingFilesChange(files.map((file, index) => ({ id: ids?.[index] ?? crypto.randomUUID(), file }))); }} onPreview={(index) => onOpenAttachment?.(pendingFiles[index].id)} showPicker={false} />}
    {pendingGoogleFiles?.map((file) => <div className="google-import-row" key={file.id}><span>{file.name} · Google Drive · Після збереження</span><Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => onPendingGoogleChange?.(pendingGoogleFiles.filter((item) => item.id !== file.id))}>Прибрати</Button></div>)}
    {onPendingGoogleChange && <GoogleDrivePicker open={googleOpen} onClose={() => setGoogleOpen(false)} onSelect={(files) => onPendingGoogleChange([...pendingGoogleFiles ?? [], ...files.filter((file) => !pendingGoogleFiles?.some((item) => item.id === file.id))])} />}
    {downloadError && <p className="form-error" role="alert">{downloadError}</p>}
    {preview && createPortal(<div className="attachment-viewer" role="dialog" aria-modal="true" aria-label={`Перегляд ${preview.name}`} onClick={closePreview} onTouchStart={(event) => { const start = event.changedTouches[0]?.clientX; touchStart.current = start !== undefined && start > 25 ? start : null; }} onTouchEnd={(event) => { const end = event.changedTouches[0]?.clientX; if (touchStart.current !== null && end !== undefined && Math.abs(end - touchStart.current) > 50) movePreview(end > touchStart.current ? -1 : 1); touchStart.current = null; }}>
      <div className="attachment-viewer-panel" onClick={(event) => event.stopPropagation()}>
        <header><div className="attachment-viewer-title"><strong title={preview.name}>{preview.name}</strong><span>{previewIndex + 1} з {previewItems.length}</span></div><div className="attachment-viewer-actions">{preview.saved && <button className="viewer-download" type="button" onClick={() => downloadFile(`${previewUrl}?download=1`, preview.name)}><Download />Завантажити</button>}<Button type="button" variant="secondary" size="icon" aria-label="Закрити перегляд" title="Закрити" onClick={closePreview}><X /></Button></div></header>
        <div className="attachment-viewer-content">{previewItems.length > 1 && <Button className="viewer-nav previous" type="button" variant="secondary" size="icon" aria-label="Попереднє вкладення" onClick={() => movePreview(-1)}><ChevronLeft /></Button>}<AttachmentContent item={preview} />{previewItems.length > 1 && <Button className="viewer-nav next" type="button" variant="secondary" size="icon" aria-label="Наступне вкладення" onClick={() => movePreview(1)}><ChevronRight /></Button>}</div>
      </div>
    </div>, document.body)}
  </section>;
}

function AttachmentTile({ attachment, url, editable, renameable, busy, onPreview, onRename, onDelete }: { attachment: Attachment; url: string; editable: boolean; renameable: boolean; busy: boolean; onPreview: () => void; onRename: (attachment: Attachment, name: string) => Promise<void>; onDelete: (attachment: Attachment) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const [name, setName] = useState(attachment.name);
  const Icon = fileIcon(attachment.contentType);
  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: PointerEvent) => { if (!menu.current?.contains(event.target as Node)) setMenuOpen(false); };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [menuOpen]);
  const save = () => {
    const next = name.trim();
    if (!next) { setName(attachment.name); setEditing(false); return; }
    void onRename(attachment, next).then(() => setEditing(false));
  };
  return <article className="attachment-item">
    <a className="attachment-preview" href={url} aria-label={`Відкрити ${attachment.name}`} title="Відкрити файл" onClick={(event) => { event.preventDefault(); onPreview(); }}>
      <div className="attachment-media">{attachment.contentType.startsWith("image/") || attachment.contentType.startsWith("video/") || attachment.contentType === "application/pdf" ? <ServerThumbnail url={`${url}/thumbnail`} fallback={<Icon />} /> : <Icon />}</div>
    </a>
    {!editing && (renameable ? <button className="attachment-name" type="button" disabled={busy} title="Перейменувати" onClick={() => setEditing(true)}>{name}</button> : <strong className="attachment-name" title={attachment.name}>{attachment.name}</strong>)}
    {!editing && <div className="attachment-actions" ref={menu}><Button type="button" variant="secondary" size="icon-xs" disabled={busy} aria-label={`Дії з файлом ${attachment.name}`} aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}><Ellipsis /></Button>{menuOpen && <div className="attachment-menu"><button type="button" onClick={() => { setMenuOpen(false); downloadFile(`${url}?download=1`, attachment.name); }}><Download />Завантажити</button>{renameable && <button type="button" onClick={() => { setMenuOpen(false); setEditing(true); }}><Pencil />Перейменувати</button>}{editable && <button type="button" className="delete" onClick={() => { setMenuOpen(false); if (window.confirm(`Видалити файл «${attachment.name}»?`)) void onDelete(attachment); }}><Trash2 />Видалити</button>}</div>}</div>}
    {editing && <div className="attachment-rename"><Input aria-label={`Нова назва для ${attachment.name}`} value={name} maxLength={255} autoFocus onChange={(event) => setName(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); save(); } else if (event.key === "Escape") { setName(attachment.name); setEditing(false); } }} /><Button type="button" variant="secondary" size="icon-xs" disabled={busy || !name.trim()} aria-label="Зберегти назву" onClick={save}><Check /></Button><Button type="button" variant="ghost" size="icon-xs" disabled={busy} aria-label="Скасувати перейменування" onClick={() => { setName(attachment.name); setEditing(false); }}><X /></Button></div>}
  </article>;
}

function AttachmentContent({ item }: { item: PreviewItem }) {
  if (item.contentType.startsWith("image/")) return item.saved ? <ProgressiveImage url={item.url} thumbnailUrl={item.thumbnailUrl} name={item.name} /> : <img src={item.url} alt={item.name} />;
  if (item.contentType.startsWith("video/")) return <OptimizedVideo url={item.url} saved={item.saved} />;
  if (item.contentType.startsWith("audio/")) return <audio src={item.url} controls autoPlay />;
  if (item.contentType === "application/pdf") return <PdfViewer url={item.url} />;
  if (item.contentType.startsWith("text/")) return <TextViewer url={item.url} />;
  return <div className="document-preview-message"><FileText /><strong>{item.name}</strong><span>Попередній перегляд цього формату недоступний. Файл можна завантажити кнопкою вище.</span></div>;
}

function TextViewer({ url }: { url: string }) {
  const [text, setText] = useState("Завантаження…");
  useEffect(() => {
    const controller = new AbortController();
    void fetch(url, { credentials: "same-origin", signal: controller.signal }).then((response) => {
      if (!response.ok) throw new Error();
      return response.text();
    }).then((value) => setText(value)).catch(() => { if (!controller.signal.aborted) setText("Не вдалося відкрити текстовий файл."); });
    return () => controller.abort();
  }, [url]);
  return <pre className="text-document-viewer">{text}</pre>;
}

function ServerThumbnail({ url, fallback }: { url: string; fallback: ReactNode }) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!failed || attempt >= 5) return;
    const timer = window.setTimeout(() => { setAttempt((value) => value + 1); setFailed(false); }, 2_000);
    return () => window.clearTimeout(timer);
  }, [attempt, failed]);
  return failed && attempt >= 5 ? fallback : <img src={`${url}?v=${attempt}`} alt="" loading="lazy" onError={() => setFailed(true)} />;
}

function ProgressiveImage({ url, thumbnailUrl, name }: { url: string; thumbnailUrl: string; name: string }) {
  const [source, setSource] = useState(thumbnailUrl);
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | null = null;
    let timer: number | undefined;
    let attempts = 0;
    const load = async () => {
      try {
        const response = await fetch(`${url}/preview`, { credentials: "same-origin", signal: controller.signal });
        if (!response.ok) throw new Error("preview pending");
        objectUrl = URL.createObjectURL(await response.blob());
        setSource(objectUrl);
      } catch {
        if (!controller.signal.aborted && attempts++ < 4) timer = window.setTimeout(() => void load(), 2_000);
      }
    };
    void load();
    return () => { controller.abort(); if (timer !== undefined) window.clearTimeout(timer); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [url]);
  return <img src={source} alt={name} />;
}

function OptimizedVideo({ url, saved }: { url: string; saved: boolean }) {
  const [optimized, setOptimized] = useState(saved);
  return <video src={optimized ? `${url}/preview` : url} controls autoPlay playsInline preload="metadata" onError={() => setOptimized(false)} />;
}
