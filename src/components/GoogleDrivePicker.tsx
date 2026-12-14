import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, File, Folder, HardDrive, Search, Share2 } from "lucide-react";
import { api, ApiError, type GoogleDriveFile, type GoogleDriveStatus } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

const errorText = (error: unknown) => error instanceof Error ? error.message : "Не вдалося виконати дію.";
const isTelegram = () => Boolean(window.Telegram?.WebApp.initData);

function DriveThumbnail({ file }: { file: GoogleDriveFile }) {
  const [failed, setFailed] = useState(false);
  const source = file.hasThumbnail ? api.googleThumbnailUrl(file.id) : null;
  return <span className="google-picker-thumbnail" aria-hidden="true">{source && !failed ? <img src={source} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} /> : file.mimeType === "application/vnd.google-apps.folder" ? <Folder size={22} /> : <File size={22} />}</span>;
}

export function GoogleDriveAccount({ onStatus }: { onStatus?: (status: GoogleDriveStatus) => void }) {
  const [status, setStatus] = useState<GoogleDriveStatus | null>(null);
  const [preparedUrl, setPreparedUrl] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const refresh = useCallback(async () => {
    try {
      const next = await api.googleStatus();
      setStatus(next); onStatus?.(next); setError("");
    } catch (reason) { setError(errorText(reason)); }
  }, [onStatus]);
  useEffect(() => {
    void refresh();
    const visible = () => { if (document.visibilityState === "visible") void refresh(); };
    const focus = () => { void refresh(); };
    const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("gis-google-drive");
    if (channel) channel.onmessage = () => { void refresh(); };
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("focus", focus);
    window.addEventListener("google-drive-status-changed", focus);
    return () => { channel?.close(); document.removeEventListener("visibilitychange", visible); window.removeEventListener("focus", focus); window.removeEventListener("google-drive-status-changed", focus); };
  }, [refresh]);
  const prepareTelegram = useCallback(async () => {
    setPending(true); setError("");
    try {
      const { url } = await api.googleConnect(window.location.pathname + window.location.search, true);
      setPreparedUrl(url);
      console.info("[Google Drive] Посилання для авторизації готове.");
    } catch (reason) {
      setPreparedUrl("");
      setError(errorText(reason));
      console.warn("[Google Drive] Не вдалося підготувати авторизацію.", { status: reason instanceof ApiError ? reason.status : null });
    } finally { setPending(false); }
  }, []);
  useEffect(() => {
    if (!isTelegram() || !status?.configured) return;
    void prepareTelegram();
    const timer = window.setInterval(() => { void prepareTelegram(); }, 8 * 60_000);
    const visible = () => { if (document.visibilityState === "visible") void prepareTelegram(); };
    document.addEventListener("visibilitychange", visible);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", visible); };
  }, [status?.configured, prepareTelegram]);
  async function openAuthorization() {
    setError("");
    if (isTelegram()) {
      if (!preparedUrl) { setError("Посилання ще готується. Спробуйте за мить."); return; }
      if (!window.Telegram?.WebApp.openLink) { setError("Telegram не підтримує відкриття зовнішнього браузера. Оновіть застосунок Telegram."); return; }
      try {
        window.Telegram.WebApp.openLink(preparedUrl);
        console.info("[Google Drive] Авторизацію відкрито через Telegram WebApp.");
        setPreparedUrl("");
        void prepareTelegram();
      } catch {
        setError("Telegram не зміг відкрити браузер. Спробуйте ще раз.");
        console.warn("[Google Drive] Telegram WebApp.openLink завершився помилкою.");
      }
      return;
    }
    let tab: Window | null = null;
    try {
      tab = window.open("about:blank", "_blank");
      if (!tab) throw new Error("Браузер заблокував нову вкладку. Дозвольте спливні вікна для GIS Calendar і повторіть спробу.");
      tab.opener = null;
      tab.document.title = "Google Drive — GIS Calendar";
      tab.document.body.textContent = "Відкриваємо авторизацію Google…";
    } catch (reason) {
      tab?.close();
      setError(errorText(reason));
      console.warn("[Google Drive] Браузер не відкрив вкладку авторизації.");
      return;
    }
    setPending(true);
    try {
      const { url } = await api.googleConnect(window.location.pathname + window.location.search, false);
      if (new URL(url).origin !== "https://accounts.google.com") throw new Error("Некоректне посилання Google OAuth.");
      if (tab.closed) throw new Error("Вкладку авторизації закрито. Спробуйте ще раз.");
      tab.location.replace(url);
      console.info("[Google Drive] Авторизацію відкрито в окремій вкладці.");
    } catch (reason) {
      tab.close();
      setError(errorText(reason));
      console.warn("[Google Drive] Не вдалося почати авторизацію.", { status: reason instanceof ApiError ? reason.status : null });
    } finally { setPending(false); }
  }
  async function disconnect() {
    if (!window.confirm("Відключити Google Drive?")) return;
    setPending(true); setError("");
    try { await api.googleDisconnect(); await refresh(); }
    catch (reason) { setError(errorText(reason)); }
    finally { setPending(false); }
  }
  return <section className="google-account">
    <div><strong>Google Drive</strong><p>{!status ? "Перевіряємо підключення…" : !status.configured ? "Інтеграцію не налаштовано на сервері." : status.reconnectRequired ? "Доступ втрачено. Підключіть акаунт повторно." : status.connected ? `Підключено: ${status.email}` : "Не підключено"}</p></div>
    {status?.configured && <div className="google-account-actions"><Button type="button" variant="outline" disabled={pending || (isTelegram() && !preparedUrl)} onClick={() => void openAuthorization()}>{pending ? "Готуємо…" : status.connected ? "Змінити акаунт" : "Підключити Google Drive"}</Button>{status.connected && <Button type="button" variant="outline" disabled={pending} onClick={() => void disconnect()}>Відключити</Button>}</div>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </section>;
}

export function GoogleDrivePicker({ open, onClose, onSelect }: { open: boolean; onClose: () => void; onSelect: (files: GoogleDriveFile[]) => void }) {
  const [status, setStatus] = useState<GoogleDriveStatus | null>(null);
  const [section, setSection] = useState<"mine" | "shared">("mine");
  const [folders, setFolders] = useState<{ id: string; name: string }[]>([]);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [files, setFiles] = useState<GoogleDriveFile[]>([]);
  const [selected, setSelected] = useState<Record<string, GoogleDriveFile>>({});
  const [nextPageToken, setNextPageToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const requestSequence = useRef(0);
  useEffect(() => {
    if (!open) return;
    document.body.classList.add("google-drive-picker-open");
    return () => document.body.classList.remove("google-drive-picker-open");
  }, [open]);
  const folderId = folders.at(-1)?.id;
  const connected = Boolean(status?.connected && !status.reconnectRequired);
  const load = useCallback(async (pageToken?: string) => {
    if (!connected || !open) return;
    const sequence = ++requestSequence.current;
    setLoading(true); setError("");
    if (!pageToken) { setFiles([]); setNextPageToken(null); }
    try {
      const result = await api.googleFiles(section, folderId, search, pageToken);
      if (sequence !== requestSequence.current) return;
      setFiles((current) => pageToken ? [...current, ...result.files] : result.files);
      setNextPageToken(result.nextPageToken);
    } catch (reason) { if (sequence === requestSequence.current) { setError(errorText(reason)); if (reason instanceof ApiError && reason.status === 401) window.dispatchEvent(new Event("google-drive-status-changed")); } }
    finally { if (sequence === requestSequence.current) setLoading(false); }
  }, [connected, open, section, folderId, search]);
  useEffect(() => { if (connected && open) void load(); }, [connected, open, load]);
  useEffect(() => () => { requestSequence.current += 1; }, [open, section, folderId, search]);
  useEffect(() => { setSelected({}); }, [status?.email]);
  useEffect(() => { if (!open) { setSelected({}); setSearch(""); setSearchInput(""); setFolders([]); } }, [open]);
  function submitSearch(event: FormEvent) { event.preventDefault(); setSearch(searchInput.trim()); }
  function changeSection(next: "mine" | "shared") { setSection(next); setFolders([]); setSearch(""); setSearchInput(""); }
  const selectedFiles = Object.values(selected);
  return <Dialog open={open} onOpenChange={(visible) => { if (!visible) onClose(); }}><DialogContent className="modal-content google-picker" overlayClassName="google-picker-overlay"><DialogHeader><DialogTitle>Google Drive</DialogTitle><DialogDescription>Оберіть файли для імпорту у вкладення об’єкта.</DialogDescription></DialogHeader>
    <GoogleDriveAccount onStatus={setStatus} />
    {connected && <>
      <div className="google-picker-tabs"><Button type="button" variant={section === "mine" ? "default" : "outline"} onClick={() => changeSection("mine")}><HardDrive data-icon="inline-start" />Мій диск</Button><Button type="button" variant={section === "shared" ? "default" : "outline"} onClick={() => changeSection("shared")}><Share2 data-icon="inline-start" />Доступні мені</Button></div>
      <form className="google-picker-search" onSubmit={submitSearch}><Input aria-label="Пошук файлів" value={searchInput} onChange={(event) => setSearchInput(event.target.value)} placeholder="Пошук файлів" /><Button type="submit" variant="outline"><Search data-icon="inline-start" />Знайти</Button></form>
      {folders.length > 0 && <Button type="button" variant="ghost" onClick={() => setFolders((current) => current.slice(0, -1))}><ArrowLeft data-icon="inline-start" />{folders.at(-1)?.name} · Назад</Button>}
      {search && <Button type="button" variant="ghost" onClick={() => { setSearch(""); setSearchInput(""); }}>Скинути пошук «{search}»</Button>}
      <div className="google-picker-list" role="list">
        {files.map((file) => file.mimeType === "application/vnd.google-apps.folder" ? <button type="button" role="listitem" className="google-picker-file" key={file.id} onClick={() => { setFolders((current) => [...current, { id: file.id, name: file.name }]); setSearch(""); setSearchInput(""); }}><DriveThumbnail file={file} /><span><strong>{file.name}</strong><small>Папка</small></span></button> : <label className="google-picker-file" key={file.id}><input type="checkbox" checked={Boolean(selected[file.id])} disabled={!file.canDownload || !file.supported} onChange={(event) => setSelected((current) => { const next = { ...current }; if (event.target.checked) next[file.id] = file; else delete next[file.id]; return next; })} /><DriveThumbnail file={file} /><span><strong>{file.name}</strong><small>{file.mimeType} · {file.size === null ? "Розмір невідомий" : `${(file.size / 1024 / 1024).toFixed(1)} МБ`}{!file.canDownload || !file.supported ? " · Імпорт недоступний" : ""}</small></span></label>)}
        {!loading && !files.length && <p className="google-picker-empty">{error || "Файлів немає."}</p>}
        {loading && <p className="google-picker-empty">Завантаження…</p>}
      </div>
      {error && files.length > 0 && <p className="form-error" role="alert">{error}</p>}
      {nextPageToken && <Button type="button" variant="outline" disabled={loading} onClick={() => void load(nextPageToken)}>Завантажити ще</Button>}
      <div className="modal-footer"><span>Обрано: {selectedFiles.length}</span><Button type="button" variant="outline" onClick={onClose}>Скасувати</Button><Button type="button" disabled={!selectedFiles.length} onClick={() => { onSelect(selectedFiles); onClose(); }}>Додати файли</Button></div>
    </>}
  </DialogContent></Dialog>;
}
