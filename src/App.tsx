import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { Archive, Bell, CalendarDays, Car, CheckCircle2, CircleUserRound, ClipboardList, ExternalLink, LogOut, Plus, Send, Settings, Shield, Users } from "lucide-react";
import { api, ApiError, type Attachment, type AuditEntry, type CurrentUser, type Employee, type GoogleDriveFile, type Notification, type ProjectDetail, type ProjectRow, type ProjectValues, type ScheduleRow, type User, type Vehicle, type WorkType } from "@/lib/api";
import { LoginView } from "@/components/LoginView";
import { ProductionProjectForm, type ConfidentialDraft } from "@/components/ProductionProjectForm";
import { ProductionPlanForm } from "@/components/ProductionPlanForm";
import { ProductionAudit, ProductionDirectories, ProductionUsers } from "@/components/ProductionAdmin";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ProductionEmployeeSchedule } from "@/components/ProductionEmployeeSchedule";
import { ProductionVehicleSchedule } from "@/components/ProductionVehicleSchedule";
import { ProductionMonthCalendar } from "@/components/ProductionMonthCalendar";
import { ProductionProjectList } from "@/components/ProductionProjectList";
import { ProjectAttachments } from "@/components/ProjectAttachments";
import { ProjectConfidential, type ConfidentialChanges } from "@/components/ProjectConfidential";
import { GoogleDriveAccount } from "@/components/GoogleDrivePicker";
import { GoogleImportProgress } from "@/components/GoogleImportProgress";
import { formatDate, formatDateTime } from "@/lib/date";
import { telegramSdkReady } from "@/telegram-bootstrap";
import { installTelegramEdgeBack, isTelegramMobileWebApp } from "@/lib/telegram-navigation";

type Screen = "projects" | "schedule" | "archive" | "employees" | "vehicles_schedule" | "users" | "directories" | "audit" | "notifications" | "profile";
const paths: Record<Screen, string> = { projects: "/projects", schedule: "/schedule", archive: "/archive", employees: "/employees", vehicles_schedule: "/vehicles", users: "/users", directories: "/directories", audit: "/audit", notifications: "/notifications", profile: "/profile" };
function screenFromPath(path: string): Screen | null {
  const normalized = path.replace(/\/+$/, "") || "/";
  if (normalized === "/") return "schedule";
  return (Object.keys(paths) as Screen[]).find((key) => paths[key] === normalized) ?? null;
}
function overlayRouteFromPath(path: string) {
  const match = path.match(/^\/objects\/([0-9a-f-]{36})(?:\/attachments\/([0-9a-f-]{36}))?\/?$/i);
  return match ? { objectId: match[1], attachmentId: match[2] ?? null } : null;
}
function objectIdFromPath(path: string) { return overlayRouteFromPath(path)?.objectId ?? null; }
const statuses = { NEW: "Новий", PLANNED: "Запланований", IN_PROGRESS: "У роботі", COMPLETED: "Завершений" };
const roleLabels = { ADMIN: "Адміністратор", MANAGER: "Менеджер", PRODUCTION_HEAD: "Керівник виробництва", PRODUCTION_EMPLOYEE: "Працівник виробництва" };
const notificationLabels: Record<string, string> = { PROJECT_CREATED: "Створено новий об’єкт", PROJECT_ARCHIVED: "Об’єкт архівовано", PROJECT_CREATED_V2: "Створено новий об’єкт", PROJECT_PLANNED: "Об’єкт заплановано", PROJECT_CHANGED: "Об’єкт змінено", PROJECT_ARCHIVED_V2: "Об’єкт архівовано", EMPLOYEE_ASSIGNED: "Вас призначено на об’єкт", EMPLOYEE_REMOVED: "Призначення скасовано", PROJECT_ARCHIVED_EMPLOYEE: "Об’єкт скасовано та архівовано", PROJECT_ATTACHMENT_ADDED: "Додано нове вкладення" };
const errorMessage = (error: unknown) => error instanceof Error ? error.message : "Не вдалося виконати дію.";
const initialData = { projects: [] as ProjectRow[], schedule: [] as ScheduleRow[], archive: [] as ProjectRow[], employees: [] as Employee[], users: [] as User[], workTypes: [] as WorkType[], vehicles: [] as Vehicle[], notifications: [] as Notification[], audit: [] as AuditEntry[] };
type Data = typeof initialData;

export default function App() {
  const [user, setUser] = useState<CurrentUser | null>(null);
  const sessionIdentity = useRef<CurrentUser | null>(null);
  const [checking, setChecking] = useState(true);
  const [connectionError, setConnectionError] = useState("");
  const [data, setData] = useState<Data>(initialData);
  const [screen, setScreen] = useState<Screen | null>(() => objectIdFromPath(window.location.pathname) ? "schedule" : screenFromPath(window.location.pathname));
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [pendingFiles, setPendingFiles] = useState<{ id: string; file: File }[]>([]);
  const [pendingDriveFiles, setPendingDriveFiles] = useState<GoogleDriveFile[]>([]);
  const [importProjectId, setImportProjectId] = useState<string | null>(null);
  const driveRequestId = useRef(crypto.randomUUID());
  const [deletedAttachmentIds, setDeletedAttachmentIds] = useState<string[]>([]);
  const [renamedAttachments, setRenamedAttachments] = useState<Record<string, { name: string; expectedName: string }>>({});
  const [confidentialChanges, setConfidentialChanges] = useState<ConfidentialChanges | null>(null);
  const [modal, setModal] = useState<"create" | "detail" | "plan" | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [createDates, setCreateDates] = useState<{ desiredStart: string; desiredEnd: string }>();
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [browserLinkPending, setBrowserLinkPending] = useState(false);
  const [browserLink, setBrowserLink] = useState<{ url: string; expiresAt: number } | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [statusMessage, setStatusMessage] = useState("");
  const [activeAttachmentId, setActiveAttachmentId] = useState<string | null>(null);
  const [formDirty, setFormDirty] = useState(false);
  const openedProjectFromUrl = useRef<string | null>(null);
  const openedProjectId = useRef<string | null>(null);
  const directRoutePrepared = useRef(false);
  const initialLoadStarted = useRef(false);
  const uploadProgressTimer = useRef<number | null>(null);
  const backInProgress = useRef(false);

  const refresh = useCallback(async (current: CurrentUser) => {
    const admin = current.role === "ADMIN", head = current.role === "PRODUCTION_HEAD", manager = current.role === "MANAGER", employee = current.role === "PRODUCTION_EMPLOYEE";
    const [projects, schedule, archive, employees, users, workTypes, vehicles, notifications, audit] = await Promise.all([
      api.projects(), api.schedule(), employee ? Promise.resolve([]) : api.projects("archive"),
      admin || head || manager ? api.employees() : Promise.resolve([]), admin ? api.users() : Promise.resolve([]),
      employee ? Promise.resolve([]) : api.workTypes(), admin || head || manager ? api.vehicles() : Promise.resolve([]),
      api.notifications(), admin ? api.audit() : Promise.resolve([]),
    ]);
    if (sessionIdentity.current?.id !== current.id || sessionIdentity.current.role !== current.role) return;
    setData({ projects, schedule, archive, employees, users, workTypes, vehicles, notifications, audit });
    setConnectionError("");
  }, []);
  const refreshProjects = useCallback(async (current: CurrentUser, includeArchive = false) => {
    const [projects, schedule, archive] = await Promise.all([
      api.projects(), api.schedule(), includeArchive && current.role !== "PRODUCTION_EMPLOYEE" ? api.projects("archive") : Promise.resolve(undefined),
    ]);
    if (sessionIdentity.current?.id !== current.id || sessionIdentity.current.role !== current.role) return;
    setData((previous) => ({ ...previous, projects, schedule, ...(archive ? { archive } : {}) }));
    setConnectionError("");
  }, []);
  const reset = useCallback(() => { sessionIdentity.current = null; setUser(null); setData(initialData); setDetail(null); setModal(null); setPendingDriveFiles([]); setImportProjectId(null); setBrowserLink(null); setConnectionError(""); }, []);
  const loadNotifications = useCallback(async (readAll = false) => {
    const current = sessionIdentity.current;
    if (!current) return;
    try {
      let notifications = await api.notifications();
      if (readAll && notifications.some((item) => !item.readAt)) {
        const { readAt } = await api.markAllNotificationsRead();
        notifications = notifications.map((item) => item.readAt ? item : { ...item, readAt });
      }
      if (sessionIdentity.current?.id === current.id && sessionIdentity.current.role === current.role) setData((previous) => ({ ...previous, notifications }));
    } catch (error) {
      if (sessionIdentity.current?.id !== current.id || sessionIdentity.current.role !== current.role) return;
      if (error instanceof ApiError && error.status === 401) reset();
      else setConnectionError(errorMessage(error));
    }
  }, [reset]);
  const loadSession = useCallback(async () => {
    try {
      await telegramSdkReady;
      const browserCode = new URLSearchParams(window.location.search).get("browser_code");
      if (browserCode) {
        window.history.replaceState(null, "", window.location.pathname);
        await api.redeemBrowserLink(browserCode);
        window.history.replaceState(null, "", paths.schedule);
      } else if (window.location.pathname === "/auth/browser") {
        window.history.replaceState(null, "", paths.schedule);
        setConnectionError("Посилання для входу відсутнє. Створіть нове у Telegram.");
        return;
      }
      let current: CurrentUser;
      const initData = window.Telegram?.WebApp.initData;
      if (initData) {
        try { current = await api.telegramLogin(initData); }
        catch (telegramError) {
          if (telegramError instanceof ApiError && (telegramError.status === 401 || telegramError.status === 403)) { reset(); return; }
          throw telegramError;
        }
      } else current = await api.me();
      if (sessionIdentity.current && (sessionIdentity.current.id !== current.id || sessionIdentity.current.role !== current.role)) { setData(initialData); setDetail(null); setModal(null); }
      sessionIdentity.current = current; setUser(current);
      if (current.telegramLinked && window.sessionStorage.getItem("telegramLinkPending")) {
        window.sessionStorage.removeItem("telegramLinkPending");
        setStatusMessage("Telegram підключено");
      }
      await refresh(current);
    }
    catch (error) { if (error instanceof ApiError && error.status === 401) reset(); else setConnectionError(errorMessage(error)); }
    finally { setChecking(false); }
  }, [refresh, reset]);
  const checkSession = useCallback(async () => {
    const previous = sessionIdentity.current;
    if (!previous) return;
    try {
      const current = await api.me();
      const changed = previous.id !== current.id || previous.role !== current.role;
      sessionIdentity.current = current;
      setUser(current);
      if (changed) {
        setData(initialData); setDetail(null); setModal(null);
        await refresh(current);
      }
      setConnectionError("");
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) reset();
      else setConnectionError(errorMessage(error));
    }
  }, [refresh, reset]);
  useEffect(() => {
    if (initialLoadStarted.current) return;
    initialLoadStarted.current = true;
    void telegramSdkReady.then(() => {
      if (window.Telegram?.WebApp.initData) {
        window.Telegram.WebApp.ready();
        window.Telegram.WebApp.expand();
      }
      return loadSession();
    });
  }, [loadSession]);
  useEffect(() => {
    const onPopState = () => {
      backInProgress.current = false;
      const route = overlayRouteFromPath(window.location.pathname);
      if (route) {
        if (openedProjectId.current === route.objectId) setActiveAttachmentId(route.attachmentId);
        else void openProject(route.objectId, false, route.attachmentId);
      } else { openedProjectId.current = null; setActiveAttachmentId(null); setScreen(screenFromPath(window.location.pathname)); setModal(null); setDetail(null); setPendingFiles([]); setPendingDriveFiles([]); setDeletedAttachmentIds([]); setRenamedAttachments({}); }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);
  const hasUnsavedChanges = formDirty || pendingFiles.length > 0 || pendingDriveFiles.length > 0 || deletedAttachmentIds.length > 0 || Object.keys(renamedAttachments).length > 0 || Boolean(confidentialChanges?.values || confidentialChanges?.files.length || confidentialChanges?.driveFiles.length || confidentialChanges?.deletedAttachmentIds.length);
  const requestBack = useCallback(() => {
    if (backInProgress.current || busy || uploading) return;
    const lockBack = () => { backInProgress.current = true; window.setTimeout(() => { backInProgress.current = false; }, 500); };
    if (confirming) { setConfirming(false); return; }
    if (activeAttachmentId) { lockBack(); closeAttachment(); return; }
    if (modal === "plan") {
      if (formDirty && !window.confirm("Вийти без збереження змін?")) return;
      setFormDirty(false); setModal(detail ? "detail" : null); return;
    }
    if (modal === "create") {
      if (formDirty && !window.confirm("Вийти без збереження змін?")) return;
      setFormDirty(false); setModal(null); return;
    }
    if (modal === "detail") {
      if (hasUnsavedChanges && !window.confirm("Вийти без збереження змін?")) return;
      lockBack(); setFormDirty(false); closeProject(); return;
    }
    const mainPath = screenFromPath(window.location.pathname);
    if (mainPath === "schedule" || window.location.pathname === "/") return;
    if (window.history.state?.appNavigation) { lockBack(); window.history.back(); }
    else { window.history.replaceState(null, "", paths.schedule); setScreen("schedule"); }
  }, [activeAttachmentId, busy, confirming, detail, formDirty, hasUnsavedChanges, modal, uploading]);
  useEffect(() => {
    const webApp = window.Telegram?.WebApp;
    if (!webApp || !isTelegramMobileWebApp(webApp)) return;
    const cleanupSwipe = installTelegramEdgeBack({ webApp, onBack: requestBack });
    const backButton = webApp.BackButton;
    const canGoBack = Boolean(confirming || modal || activeAttachmentId || (screen && screen !== "schedule"));
    if (canGoBack) backButton?.show(); else backButton?.hide();
    backButton?.onClick(requestBack);
    return () => { cleanupSwipe(); backButton?.offClick(requestBack); backButton?.hide(); };
  }, [activeAttachmentId, confirming, modal, requestBack, screen, user?.id]);
  useEffect(() => {
    if (!user) return;
    const timer = window.setInterval(() => void checkSession(), 60_000);
    const visible = () => { if (document.visibilityState === "visible") void checkSession(); };
    document.addEventListener("visibilitychange", visible);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", visible); };
  }, [Boolean(user), checkSession]);
  useEffect(() => {
    if (!user) return;
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void loadNotifications(screen === "notifications"); }, 15_000);
    return () => window.clearInterval(timer);
  }, [user?.id, user?.role, loadNotifications, screen]);
  useEffect(() => {
    if (user && screen === "notifications") void loadNotifications(true);
  }, [user?.id, user?.role, loadNotifications, screen]);
  useEffect(() => {
    if (!statusMessage) return;
    const timer = window.setTimeout(() => setStatusMessage(""), 4_000);
    return () => window.clearTimeout(timer);
  }, [statusMessage]);
  useEffect(() => {
    if (!user) return;
    const directRoute = overlayRouteFromPath(window.location.pathname);
    if (directRoute) {
      if (!directRoutePrepared.current && !window.history.state?.objectOverlay) {
        directRoutePrepared.current = true;
        window.history.replaceState(null, "", paths.schedule);
        window.history.pushState({ objectOverlay: true }, "", `/objects/${directRoute.objectId}`);
        if (directRoute.attachmentId) window.history.pushState({ attachmentOverlay: true }, "", `/objects/${directRoute.objectId}/attachments/${directRoute.attachmentId}`);
      }
      void openProject(directRoute.objectId, false, directRoute.attachmentId);
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const projectId = params.get("project");
    if (!projectId || openedProjectFromUrl.current === projectId || !/^[0-9a-f-]{36}$/i.test(projectId)) return;
    openedProjectFromUrl.current = projectId;
    void openProject(projectId).finally(() => {
      params.delete("project");
      window.history.replaceState(null, "", `${window.location.pathname}${params.size ? `?${params}` : ""}`);
    });
  }, [user?.id]);
  async function reload() {
    if (!user) return;
    try { await refresh(user); }
    catch (error) { if (error instanceof ApiError && error.status === 401) reset(); throw error; }
  }
  async function perform(action: () => Promise<void>) { setBusy(true); setConnectionError(""); try { await action(); } catch (error) { if (error instanceof ApiError && error.status === 401) reset(); else setConnectionError(errorMessage(error)); } finally { setBusy(false); } }
  async function refreshAfterWrite(message: string, update: () => Promise<void>) {
    try { await update(); }
    catch (error) {
      if (error instanceof ApiError && error.status === 401) reset();
      else setConnectionError(`${message} Не вдалося оновити дані на екрані. Оновіть сторінку.`);
    }
  }
  async function openProject(id: string, updateHistory = true, attachmentId: string | null = null) {
    await perform(async () => {
      const [project, files] = await Promise.all([api.project(id), api.attachments(id)]);
      if (updateHistory) window.history.pushState({ objectOverlay: true }, "", `/objects/${id}`);
      openedProjectId.current = id;
      setFormDirty(false); setConfidentialChanges(null); setPendingFiles([]); setPendingDriveFiles([]); driveRequestId.current = crypto.randomUUID(); setDeletedAttachmentIds([]); setRenamedAttachments({}); setDetail(project); setAttachments(files); setModal("detail");
      if (attachmentId && (files.some((file) => file.id === attachmentId) || project.confidential?.attachments.some((file) => file.id === attachmentId))) setActiveAttachmentId(attachmentId);
      else {
        setActiveAttachmentId(null);
        if (attachmentId) {
          setConnectionError("Вкладення видалено або воно недоступне.");
          if (window.history.state?.attachmentOverlay) window.history.back();
          else window.history.replaceState({ objectOverlay: true }, "", `/objects/${id}`);
        }
      }
    });
  }
  function closeProject() {
    openedProjectId.current = null; setActiveAttachmentId(null); setFormDirty(false); setModal(null); setDetail(null); setConfidentialChanges(null); setPendingFiles([]); setPendingDriveFiles([]); setDeletedAttachmentIds([]); setRenamedAttachments({});
    if (objectIdFromPath(window.location.pathname)) {
      if (window.history.state?.objectOverlay) window.history.back();
      else { window.history.replaceState(null, "", paths.schedule); setScreen("schedule"); }
    }
  }
  function openAttachment(attachmentId: string) {
    if (!detail) return;
    window.history.pushState({ attachmentOverlay: true }, "", `/objects/${detail.project.id}/attachments/${attachmentId}`);
    setActiveAttachmentId(attachmentId);
  }
  function replaceAttachment(attachmentId: string) {
    if (!detail) return;
    window.history.replaceState({ attachmentOverlay: true }, "", `/objects/${detail.project.id}/attachments/${attachmentId}`);
    setActiveAttachmentId(attachmentId);
  }
  function closeAttachment() {
    if (!detail) return;
    if (window.history.state?.attachmentOverlay) window.history.back();
    else {
      window.history.replaceState({ objectOverlay: true }, "", `/objects/${detail.project.id}`);
      setActiveAttachmentId(null);
    }
  }
  async function uploadFiles(projectId: string, files: File[], upload: typeof api.upload = api.upload) {
    const failed: string[] = [];
    if (!files.length) return failed;
    const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    const uploadQueue = files.map((file, index) => ({ file, index })).sort((left, right) => right.file.size - left.file.size);
    const loadedBytes = new Map<number, number>();
    const updateProgress = () => setUploadProgress(totalBytes ? Math.round(Array.from(loadedBytes.values()).reduce((sum, size) => sum + size, 0) / totalBytes * 100) : 100);
    if (uploadProgressTimer.current !== null) window.clearTimeout(uploadProgressTimer.current);
    setUploading(true);
    setUploadProgress(0);
    try {
      for (let index = 0; index < uploadQueue.length; index += 2) {
        await Promise.all(uploadQueue.slice(index, index + 2).map(async ({ file, index: fileIndex }) => {
          try { await upload(projectId, file, (progress) => { loadedBytes.set(fileIndex, file.size * progress); updateProgress(); }); }
          catch { failed.push(file.name); }
          finally { loadedBytes.set(fileIndex, file.size); updateProgress(); }
        }));
      }
    } finally {
      setUploading(false);
      uploadProgressTimer.current = window.setTimeout(() => { setUploadProgress(null); uploadProgressTimer.current = null; }, 600);
    }
    return failed;
  }
  function reportFailedUploads(failed: string[]) {
    if (failed.length) setConnectionError(`Об’єкт збережено, але не вдалося завантажити файли: ${failed.join(", ")}. Додайте їх у картці об’єкта.`);
  }
  async function startDriveImports(projectId: string, regular: GoogleDriveFile[], privateFiles: GoogleDriveFile[], requestId: string) {
    const failed: string[] = [];
    let queued = false;
    for (const [items, confidential] of [[regular, false], [privateFiles, true]] as const) {
      for (let index = 0; index < items.length; index += 20) {
        const batch = items.slice(index, index + 20);
        try { await api.googleImport(projectId, requestId, confidential, batch); queued = true; }
        catch (error) { failed.push(`${batch.map((file) => file.name).join(", ")}: ${errorMessage(error)}`); }
      }
    }
    if (queued) setImportProjectId(projectId);
    return failed;
  }
  async function saveProject(values: ProjectValues, files: File[], confidential?: ConfidentialDraft, driveFiles: GoogleDriveFile[] = [], formDriveRequestId?: string) {
    if (!user) return;
    let failed: string[] = [];
    let confidentialFailed: string[] = [];
    let driveImportFailures: string[] = [];
    let confidentialValuesFailed = false;
    if (modal === "detail" && detail) {
      try {
        const current = await api.project(detail.project.id);
        if (current.project.archivedAt) throw new ApiError(404, "Об’єкт архівовано під час редагування.");
        const changes: Partial<ProjectValues> = {};
        for (const key of Object.keys(values) as (keyof ProjectValues)[]) {
          if (values[key] !== detail.project[key]) Object.assign(changes, { [key]: values[key] });
        }
        if (Object.keys(changes).length) await api.updateProject(detail.project.id, changes);
        if (confidentialChanges?.values) await api.saveConfidential(detail.project.id, confidentialChanges.values);
        for (const [attachmentId, rename] of Object.entries(renamedAttachments)) {
          if (!deletedAttachmentIds.includes(attachmentId)) await api.updateAttachment(detail.project.id, attachmentId, rename.name, rename.expectedName);
        }
        for (const attachmentId of deletedAttachmentIds) await api.deleteAttachment(detail.project.id, attachmentId);
        for (const attachmentId of confidentialChanges?.deletedAttachmentIds ?? []) await api.deleteConfidentialAttachment(detail.project.id, attachmentId);
        failed = await uploadFiles(detail.project.id, pendingFiles.map((item) => item.file));
        if (confidentialChanges?.files.length) confidentialFailed = await uploadFiles(detail.project.id, confidentialChanges.files, api.uploadConfidential);
        driveImportFailures = await startDriveImports(detail.project.id, pendingDriveFiles, confidentialChanges?.driveFiles ?? [], driveRequestId.current);
      } catch (error) {
        if (error instanceof ApiError && (error.status === 404 || (error.status === 403 && (pendingFiles.length || deletedAttachmentIds.length || Object.keys(renamedAttachments).length || confidentialChanges?.values || confidentialChanges?.files.length || confidentialChanges?.deletedAttachmentIds.length)))) {
          closeProject();
          await refreshProjects(user, true);
          setConnectionError("Об’єкт архівовано під час редагування. Незбережені зміни скинуто.");
          return;
        }
        throw error;
      }
    } else {
      const project = await api.createProject(values);
      failed = await uploadFiles(project.id, files);
      if (confidential && (confidential.cost !== null || confidential.comment !== null)) {
        try { await api.saveConfidential(project.id, { cost: confidential.cost, comment: confidential.comment, expectedUpdatedAt: null }); }
        catch { confidentialValuesFailed = true; }
      }
      if (confidential?.files.length) confidentialFailed = await uploadFiles(project.id, confidential.files, api.uploadConfidential);
      driveImportFailures = await startDriveImports(project.id, driveFiles, confidential?.driveFiles ?? [], formDriveRequestId ?? crypto.randomUUID());
    }
    if (modal === "detail" && detail) {
      closeProject();
      await refreshAfterWrite("Зміни збережено.", () => refreshProjects(user));
      reportFailedUploads(failed);
      if (confidentialFailed.length) setConnectionError(`Дані збережено, але не вдалося завантажити конфіденційні файли: ${confidentialFailed.join(", ")}.`);
      if (driveImportFailures.length) setConnectionError(`Об’єкт збережено, але імпорт із Google Drive не почався: ${driveImportFailures.join("; ")}. Додайте файли повторно.`);
      return;
    }
    setModal(null); setDetail(null);
    await refreshAfterWrite("Об’єкт створено.", () => refreshProjects(user));
    reportFailedUploads(failed);
    if (confidentialValuesFailed || confidentialFailed.length) setConnectionError(`Об’єкт створено, але не вдалося зберегти частину конфіденційних даних${confidentialFailed.length ? `: ${confidentialFailed.join(", ")}` : ""}. Додайте їх у картці об’єкта.`);
    if (driveImportFailures.length) setConnectionError(`Об’єкт створено, але імпорт із Google Drive не почався: ${driveImportFailures.join("; ")}. Додайте файли повторно.`);
  }
  async function refreshDetail(id: string) { const [project, files] = await Promise.all([api.project(id), api.attachments(id)]); setDetail(project); setAttachments(files); }
  async function logout() { await perform(async () => { await api.logout(); reset(); }); }
  async function prepareBrowserLink() {
    if (browserLinkPending) return;
    setBrowserLinkPending(true);
    try {
      const { code } = await api.createBrowserLink();
      setBrowserLink({ url: `${window.location.origin}/?browser_code=${encodeURIComponent(code)}`, expiresAt: Date.now() + 60_000 });
    } catch (error) {
      setConnectionError(errorMessage(error));
    } finally { setBrowserLinkPending(false); }
  }
  function openInBrowser() {
    if (!browserLink) return;
    if (Date.now() >= browserLink.expiresAt) {
      setBrowserLink(null);
      setConnectionError("Посилання прострочене. Створіть нове у Telegram.");
      return;
    }
    try {
      if (window.Telegram?.WebApp.openLink) window.Telegram.WebApp.openLink(browserLink.url);
      else if (!window.open(browserLink.url, "_blank")) throw new Error("Дозвольте відкриття нового вікна та повторіть спробу.");
      setBrowserLink(null);
    } catch (error) { setConnectionError(errorMessage(error)); }
  }
  async function connectTelegram() { await perform(async () => { const { url } = await api.telegramLink(); window.sessionStorage.setItem("telegramLinkPending", "1"); window.location.assign(url); }); }
  function navigate(event: MouseEvent<HTMLAnchorElement>, target: Screen) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (window.location.pathname !== paths[target]) window.history.pushState({ appNavigation: true }, "", paths[target]);
    setScreen(target); setModal(null); setDetail(null);
  }
  if (checking) return <div className="empty-state">Завантаження…</div>;
  if (!user) return connectionError ? <div className="login-page"><div className="login-card"><p role="alert">{connectionError}</p><Button onClick={() => void loadSession()}>Спробувати ще раз</Button></div></div> : <LoginView onLogin={(current) => { sessionIdentity.current = current; setUser(current); void refresh(current).catch((error) => setConnectionError(errorMessage(error))); }} />;
  const admin = user.role === "ADMIN", head = user.role === "PRODUCTION_HEAD", manager = user.role === "MANAGER", employee = user.role === "PRODUCTION_EMPLOYEE";
  const canPlan = admin || head, canCreate = admin || manager;
  const unreadNotifications = data.notifications.filter((item) => !item.readAt).length;
  const nav: { key: Screen; title: string; icon: typeof Users }[] = [
    { key: "schedule", title: "Графік", icon: CalendarDays },
    { key: "projects", title: employee ? "Мої об’єкти" : manager ? "Мої об’єкти" : "Об’єкти", icon: ClipboardList },
    ...(!employee ? [{ key: "archive" as const, title: "Архів", icon: Archive }] : []),
    ...(admin || head || manager ? [{ key: "employees" as const, title: "Працівники", icon: Users }] : []),
    ...(admin || head || manager ? [{ key: "vehicles_schedule" as const, title: "Автомобілі", icon: Car }] : []),
    ...(admin ? [{ key: "users" as const, title: "Користувачі", icon: Users }, { key: "directories" as const, title: "Довідники", icon: Settings }, { key: "audit" as const, title: "Аудит", icon: Shield }] : []),
    { key: "notifications", title: `Сповіщення${unreadNotifications ? ` (${unreadNotifications})` : ""}`, icon: Bell },
    { key: "profile", title: "Профіль", icon: CircleUserRound },
  ];
  const effectiveScreen = nav.some((item) => item.key === screen) ? screen : null;
  const currentRows = effectiveScreen === "archive" ? data.archive : data.projects;
  const canEdit = Boolean(detail && !detail.project.archivedAt && (admin || head || (manager && detail.project.managerId === user.id)));
  return <div className="app-shell">
    {statusMessage && <div className="toast-message" role="status"><CheckCircle2 size={16} />{statusMessage}</div>}
    {uploadProgress !== null && <div className="upload-progress" role="status" aria-live="polite"><div><strong>Завантаження вкладень</strong><span>{uploadProgress}%</span></div><div className="upload-progress-track" role="progressbar" aria-label="Завантаження вкладень" aria-valuemin={0} aria-valuemax={100} aria-valuenow={uploadProgress}><span style={{ width: `${uploadProgress}%` }} /></div></div>}
    {modal !== "detail" && importProjectId && <GoogleImportProgress projectId={importProjectId} />}
    <header className="topbar"><div className="brand-lockup"><div className="brand-mark"><img src="/assets/gis-logo.png" alt="" /></div><div><strong>GIS Calendar</strong><span>ВИРОБНИЦТВО</span></div></div><div className="production-account"><span className="account-name">{user.name}</span>{Boolean(window.Telegram?.WebApp.initData) && <Button variant="outline" onClick={() => void prepareBrowserLink()} disabled={busy || browserLinkPending}><ExternalLink data-icon="inline-start" />Відкрити у браузері</Button>}{!user.telegramLinked && <Button className="telegram-connect-button" variant="outline" onClick={() => void connectTelegram()} disabled={busy} aria-label="Підключити Telegram"><Send data-icon="inline-start" /><span className="telegram-connect-label">Підключити Telegram</span></Button>}<Button variant="outline" onClick={() => void logout()} disabled={busy}><LogOut data-icon="inline-start" />Вийти</Button></div></header>
    <div className="production-layout"><nav className="production-nav" aria-label="Основна навігація">{nav.map(({ key, title, icon: Icon }) => <a key={key} href={paths[key]} className={`nav-link ${effectiveScreen === key ? "active" : ""}`} aria-current={effectiveScreen === key ? "page" : undefined} onClick={(event) => navigate(event, key)}><Icon size={17} />{title}</a>)}</nav>
      <main className="main-content"><div className="content-inner">
        {connectionError && <div className="connection-alert" role="alert">{connectionError} <button onClick={() => void loadSession()}>Повторити</button></div>}
        {!effectiveScreen && <section className="page-stack"><div className="page-heading"><h1>{screen ? "Доступ до сторінки обмежено" : "Сторінку не знайдено"}</h1></div><a href={paths.schedule} onClick={(event) => navigate(event, "schedule")}>Перейти до графіка</a></section>}
        {(effectiveScreen === "projects" || effectiveScreen === "archive") && <section className="page-stack"><div className="page-heading"><div><p className="eyebrow">ВИРОБНИЦТВО</p><h1>{effectiveScreen === "archive" ? "Архів об’єктів" : manager || employee ? "Мої об’єкти" : "Об’єкти"}</h1></div>{effectiveScreen === "projects" && canCreate && <Button onClick={() => { setCreateDates(undefined); setModal("create"); }}><Plus data-icon="inline-start" />Новий об’єкт</Button>}{effectiveScreen === "archive" && admin && Boolean(data.archive.length) && <Button variant="destructive" disabled={busy} onClick={() => { if (window.confirm("Безповоротно видалити весь архів разом із файлами та історією?")) void perform(async () => { await api.clearArchive(); setModal(null); setDetail(null); await reload(); }); }}>Очистити весь архів</Button>}</div><ProductionProjectList rows={currentRows} open={openProject} filters={effectiveScreen === "projects"} showManagerFilter={effectiveScreen === "projects" && (admin || head)} purge={effectiveScreen === "archive" && admin ? (id) => { if (window.confirm("Безповоротно видалити цей об’єкт разом із файлами та історією?")) void perform(async () => { await api.purgeArchivedProject(id); if (detail?.project.id === id) { setModal(null); setDetail(null); } await reload(); }); } : undefined} /></section>}
        {effectiveScreen === "schedule" && <ProductionMonthCalendar rows={data.schedule} employeeId={employee ? user.id : undefined} onSelectDates={canCreate ? (desiredStart, desiredEnd) => { setCreateDates({ desiredStart, desiredEnd }); setModal("create"); } : undefined} onOpen={(id) => void openProject(id)} />}
        {effectiveScreen === "employees" && <ProductionEmployeeSchedule employees={data.employees} rows={data.schedule} onOpen={(id) => void openProject(id)} />}
        {effectiveScreen === "vehicles_schedule" && <ProductionVehicleSchedule vehicles={data.vehicles} rows={data.schedule} onOpen={(id) => void openProject(id)} />}
        {effectiveScreen === "users" && admin && <ProductionUsers users={data.users} refresh={reload} />}
        {effectiveScreen === "directories" && admin && <ProductionDirectories workTypes={data.workTypes} vehicles={data.vehicles} refresh={reload} />}
        {effectiveScreen === "audit" && admin && <ProductionAudit entries={data.audit} users={data.users} projects={[...data.projects, ...data.archive]} workTypes={data.workTypes} vehicles={data.vehicles} />}
        {effectiveScreen === "notifications" && <section className="page-stack"><div className="page-heading"><h1>Сповіщення</h1>{Boolean(data.notifications.length) && <Button variant="destructive" disabled={busy} onClick={() => { if (window.confirm("Очистити всі сповіщення? Відновити їх буде неможливо.")) void perform(async () => { await api.clearNotifications(); setData((previous) => ({ ...previous, notifications: [] })); }); }}>Очистити сповіщення</Button>}</div><div className="production-list">{data.notifications.map((notice) => { const canOpenNotice = Boolean(notice.projectId && notice.canOpen); const openNotice = () => { if (canOpenNotice) void openProject(notice.projectId!); }; return <article className={`production-panel production-row notification-panel ${canOpenNotice ? "is-clickable" : ""}`} key={notice.id} role={canOpenNotice ? "button" : undefined} tabIndex={canOpenNotice ? 0 : undefined} onClick={openNotice} onKeyDown={(event) => { if (canOpenNotice && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); openNotice(); } }}><div><strong>{notificationLabels[notice.type] ?? "Системне сповіщення"}{notice.payload?.projectName || notice.projectName ? `: ${notice.payload?.projectName || notice.projectName}` : ""}</strong><p>{formatDateTime(notice.createdAt)} · {notice.readAt ? "Прочитано" : "Нове"}</p>{notice.payload && <>{notice.payload.manager !== undefined && <><p>Менеджер: {notice.payload.manager}</p><p>Дати: {period(notice.payload.start ?? null, notice.payload.end ?? null)}</p><p>Тип робіт: {notice.payload.workType}</p><p>Обсяг робіт: {notice.payload.volume || "Не вказано"}</p>{notice.payload.team && <p>Бригада: {notice.payload.team.join(", ") || "Не призначена"}</p>}{notice.payload.vehicles && <p>Автомобілі: {notice.payload.vehicles.join(", ") || "Не призначені"}</p>}</>}{notice.payload.changes?.map((change, index) => <p key={`${change.field}-${index}`}>{change.field}: {formatChangeValue(change.field, change.before)} → {formatChangeValue(change.field, change.after)}</p>)}</>}</div></article>; })}{!data.notifications.length && <p>Сповіщень поки немає.</p>}</div></section>}
        {effectiveScreen === "profile" && <section className="page-stack"><div className="page-heading"><h1>Профіль</h1></div><div className="production-panel"><strong>{user.name}</strong><p>{roleLabels[user.role]}</p></div><h2>Інтеграції</h2><GoogleDriveAccount /></section>}
      </div></main>
    </div>
    <Dialog open={modal !== null} onOpenChange={(open) => { if (!open && !uploading) requestBack(); }}><DialogContent className={`modal-content production-modal${modal === "detail" ? " project-card-modal" : ""}`}>
      {connectionError && <p className="form-error" role="alert">{connectionError}</p>}
      {modal === "create" && <><DialogHeader><DialogTitle>Новий об’єкт</DialogTitle><DialogDescription>Об’єкт одразу стане доступним керівнику виробництва.</DialogDescription></DialogHeader><ProductionProjectForm initialDates={createDates} workTypes={data.workTypes} managers={data.users} isAdmin={admin} isManager={manager} onSave={saveProject} onCancel={requestBack} onDirtyChange={setFormDirty} /></>}
      {modal === "plan" && detail && <><DialogHeader><DialogTitle>Планування об’єкта</DialogTitle><DialogDescription>{detail.project.name}</DialogDescription></DialogHeader><ProductionPlanForm key={detail.project.id} detail={detail} employees={data.employees} vehicles={data.vehicles} onDirtyChange={setFormDirty} onSaved={async () => { setFormDirty(false); await refreshAfterWrite("План збережено.", async () => { await Promise.all([refreshDetail(detail.project.id), refreshProjects(user)]); }); setModal("detail"); }} /></>}
      {modal === "detail" && detail && <><DialogHeader><DialogTitle>{detail.project.name}</DialogTitle><DialogDescription>{statuses[detail.status]}</DialogDescription></DialogHeader><div className="form-stack">
        <ProductionProjectForm key={`${detail.project.id}-${detail.project.updatedAt}`} formId="project-detail-form" showActions={false} initial={detail.project} editable={canEdit} managerName={detail.managerName} workTypeName={detail.workTypeName} isManager={manager} isAdmin={admin} workTypes={data.workTypes} managers={data.users} onSave={saveProject} onDirtyChange={setFormDirty} />
        <div className="production-detail-grid"><div><span>Підтвердження</span><strong>{detail.project.confirmedAt ? "100%" : "Попередньо"}</strong></div><div><span>Телефон менеджера</span><strong>{detail.managerPhone || "Не вказано"}</strong></div><div><span>Планові дати</span><strong>{period(detail.project.plannedStart, detail.project.plannedEnd)}</strong></div><div><span>Бригада</span><strong>{detail.team.length ? detail.team.map((person) => <span className="project-team-contact" key={person.id}>{person.name}{person.responsible ? " (відповідальний)" : ""} · {person.phone || "Телефон не вказано"}</span>) : "Не призначена"}</strong></div><div><span>Автомобілі</span><strong>{detail.vehicles.map((vehicle) => `${vehicle.name} (${vehicle.registration})`).join(", ") || "Не призначені"}</strong></div>{detail.project.archivedAt && <div><span>Архівовано</span><strong>{formatDateTime(detail.project.archivedAt)}</strong></div>}</div>
        <ProjectAttachments attachments={attachments} projectId={detail.project.id} canAdd={canEdit} canDelete={(file) => canEdit && (admin || file.uploaderId === user.id)} busy={busy || uploading} attachmentUrl={api.attachmentUrl} archiveUrl={api.attachmentsArchiveUrl} onUpload={async () => undefined} onRename={async (file, name) => setRenamedAttachments((current) => { const next = { ...current }; if (name === file.name) delete next[file.id]; else next[file.id] = { name, expectedName: file.name }; return next; })} onDelete={async () => undefined} pendingFiles={canEdit ? pendingFiles : undefined} onPendingFilesChange={canEdit ? setPendingFiles : undefined} pendingGoogleFiles={canEdit ? pendingDriveFiles : undefined} onPendingGoogleChange={canEdit ? setPendingDriveFiles : undefined} pendingDeleteIds={canEdit ? deletedAttachmentIds : undefined} onPendingDeleteChange={canEdit ? setDeletedAttachmentIds : undefined} activeAttachmentId={activeAttachmentId} onOpenAttachment={openAttachment} onReplaceAttachment={replaceAttachment} onCloseAttachment={requestBack} />
        <GoogleImportProgress projectId={detail.project.id} onCompleted={() => { void refreshDetail(detail.project.id).catch((error) => setConnectionError(errorMessage(error))); }} />
        {detail.confidential && <ProjectConfidential key={`${detail.project.id}-${detail.confidential.updatedAt ?? "empty"}-${detail.confidential.attachments.map((file) => file.id).join("-")}`} projectId={detail.project.id} information={detail.confidential} busy={busy || uploading} attachmentUrl={api.confidentialAttachmentUrl} archiveUrl={api.confidentialAttachmentsArchiveUrl} onChanges={setConfidentialChanges} activeAttachmentId={activeAttachmentId} onOpenAttachment={openAttachment} onReplaceAttachment={replaceAttachment} onCloseAttachment={requestBack} />}
        {canEdit && <label><input type="checkbox" checked={Boolean(detail.project.confirmedAt)} disabled={Boolean(detail.project.confirmedAt) || busy} onChange={() => setConfirming(true)} /> Підтвердити об’єкт</label>}
        <div className="production-actions project-detail-actions">{canPlan && !detail.project.archivedAt && <Button variant="outline" onClick={() => { setFormDirty(false); setModal("plan"); }}>Планувати</Button>}{!detail.project.archivedAt && (admin || head || (manager && detail.project.managerId === user.id)) && <Button variant="destructive" disabled={busy} onClick={() => { if (window.confirm("Архівувати об’єкт? Відновлення недоступне.")) void perform(async () => { await api.archiveProject(detail.project.id); setModal(null); await refreshAfterWrite("Об’єкт архівовано.", () => refreshProjects(user, true)); }); }}>Архівувати</Button>}{canPlan && detail.project.plannedStart && <Button variant="outline" disabled={busy} onClick={() => { if (window.confirm("Зняти об’єкт із планування?")) void perform(async () => { await api.removePlan(detail.project.id); await refreshDetail(detail.project.id); await refreshProjects(user); }); }}>Зняти з планування</Button>}{canEdit && <Button className="project-detail-save" type="submit" form="project-detail-form" disabled={busy || uploading || confidentialChanges?.valid === false}>Зберегти</Button>}</div>
      </div></>}
    </DialogContent></Dialog>
    <Dialog open={confirming} onOpenChange={(open) => { if (!open) requestBack(); }}><DialogContent className="modal-content"><DialogHeader><DialogTitle>Підтвердити об’єкт?</DialogTitle><DialogDescription>Підтвердження об’єкта незворотне. Після підтвердження та планування призначені працівники отримуватимуть Telegram-сповіщення про зміни об’єкта. Скасувати підтвердження неможливо.</DialogDescription></DialogHeader><div className="modal-footer"><Button variant="outline" onClick={() => setConfirming(false)} disabled={busy}>Скасувати</Button><Button disabled={busy} onClick={() => void perform(async () => { if (!detail) return; await api.confirmProject(detail.project.id); setConfirming(false); await refreshDetail(detail.project.id); await refreshProjects(user); })}>Підтвердити</Button></div></DialogContent></Dialog>
    <Dialog open={browserLink !== null} onOpenChange={(open) => { if (!open) setBrowserLink(null); }}><DialogContent className="modal-content"><DialogHeader><DialogTitle>Відкрити GIS у браузері?</DialogTitle><DialogDescription>Одноразове посилання дійсне протягом хвилини.</DialogDescription></DialogHeader><div className="modal-footer"><Button variant="outline" onClick={() => setBrowserLink(null)}>Скасувати</Button><Button onClick={openInBrowser}><ExternalLink data-icon="inline-start" />Відкрити</Button></div></DialogContent></Dialog>
  </div>;
}

const dateFields = new Set(["desiredStart", "desiredEnd", "plannedStart", "plannedEnd"]);
function formatChangeValue(field: string, value: string | null) {
  if (dateFields.has(field)) return formatDate(value, "—");
  if (field === "archivedAt") return formatDateTime(value, "—");
  return value || "—";
}
function period(start: string | null, end: string | null) { return start && end ? `${formatDate(start)} — ${formatDate(end)}` : "Не вказано"; }
