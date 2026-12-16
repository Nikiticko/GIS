export type Role = "ADMIN" | "MANAGER" | "PRODUCTION_HEAD" | "PRODUCTION_EMPLOYEE";
export type Status = "NEW" | "PLANNED" | "IN_PROGRESS" | "COMPLETED";
export interface CurrentUser { id: string; name: string; role: Role; telegramLinked: boolean; confidentialAccess: boolean }
export interface User extends CurrentUser { phone: string | null; active: boolean; foreman: boolean; keyCode: string; updatedAt: string; telegramUsername: string | null; telegramDeliveryError: boolean }
export interface Employee { id: string; name: string; phone: string | null; active: boolean; foreman: boolean }
export interface EmployeeAbsence { id: string; employeeId: string; reason: string; start: string; end: string; createdAt: string }
export interface VehicleAbsence { id: string; vehicleId: string; reason: string; start: string; end: string; createdAt: string }
export interface WorkType { id: string; name: string; active: boolean }
export interface Vehicle { id: string; name: string; registration: string; active: boolean }
export interface Project {
  id: string; name: string; managerId: string; creatorId: string; workTypeId: string;
  address: string; locationUrl: string | null; volume: string | null; information: string | null;
  desiredStart: string | null; desiredEnd: string | null; plannedStart: string | null; plannedEnd: string | null;
  confirmedAt: string | null; archivedAt: string | null; createdAt: string; updatedAt: string;
}
export interface ProjectRow { project: Project; workTypeName: string; status: Status; managerName: string }
export interface ScheduleRow extends ProjectRow { employeeIds: string[]; vehicleIds: string[]; team: string[]; vehicles: string[] }
export interface ProjectDetail extends ProjectRow {
  managerPhone: string | null;
  team: { id: string; name: string; phone: string | null; responsible: boolean }[];
  vehicles: Pick<Vehicle, "id" | "name" | "registration">[];
  confidential?: ConfidentialInformation;
}
export interface Attachment { id: string; projectId: string; uploaderId: string; name: string; contentType: string; size: number; createdAt: string }
export interface GoogleDriveFile { id: string; name: string; mimeType: string; size: number | null; canDownload: boolean; supported: boolean; hasThumbnail: boolean }
export interface GoogleDriveStatus { configured: boolean; connected: boolean; email: string | null; reconnectRequired: boolean }
export interface GoogleImportJob { id: string; fileId: string; name: string; status: "PENDING" | "RUNNING" | "DONE" | "FAILED" | "CANCELED"; bytesLoaded: number; size: number | null; error: string | null; confidential: boolean }
export interface ConfidentialInformation { cost: string | null; comment: string | null; updatedAt: string | null; attachments: Attachment[]; canEdit: boolean }
export interface Notification { id: string; type: string; projectId: string | null; projectName: string | null; canOpen: boolean; createdAt: string; readAt: string | null; payload: { projectName: string; manager?: string; address?: string | null; locationUrl?: string | null; start?: string | null; end?: string | null; workType?: string; volume?: string | null; information?: string | null; responsible?: string | null; team?: string[]; vehicles?: string[]; changes?: { field: string; before: string | null; after: string | null }[] } | null }
export interface AuditEntry { id: string; actorId: string; entityType: string; entityId: string; action: string; field: string | null; oldValue: string | null; newValue: string | null; createdAt: string }
export interface Conflict { resourceId: string; resourceName: string; projectId: string; projectName: string; overlapStart: string; overlapEnd: string }
export interface Conflicts { employees: Conflict[]; vehicles: Conflict[]; absences: Conflict[]; vehicleAbsences: Conflict[] }
export interface Plan { start: string; end: string; employeeIds: string[]; responsibleId: string; vehicleIds: string[]; confirmConflicts: boolean; expectedUpdatedAt: string; information?: string | null }
export interface Availability { employees: BusyResource[]; vehicles: BusyResource[]; absences: { id: string; resourceId: string; reason: string; start: string; end: string }[]; vehicleAbsences: { id: string; resourceId: string; reason: string; start: string; end: string }[] }
interface BusyResource { resourceId: string; projectId: string; projectName: string; start: string; end: string }
export type ProjectValues = Pick<Project, "name" | "workTypeId" | "address" | "locationUrl" | "volume" | "information" | "desiredStart" | "desiredEnd"> & { managerId?: string };

export class ApiError extends Error {
  constructor(public status: number, message: string, public conflicts?: Conflicts) { super(message); }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, { ...options, credentials: "same-origin", headers: options.body instanceof FormData ? options.headers : { ...(options.body ? { "Content-Type": "application/json" } : {}), ...options.headers } });
  } catch {
    throw new ApiError(0, "Не вдалося з’єднатися із сервером.");
  }
  if (!response.ok) {
    let data: { error?: string; conflicts?: Conflicts } = {};
    try { data = await response.json() as typeof data; } catch { /* server may be unavailable */ }
    throw new ApiError(response.status, data.error || "Не вдалося виконати запит.", data.conflicts);
  }
  return response.json() as Promise<T>;
}
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

function uploadFile(path: string, file: File, onProgress?: (progress: number) => void) {
  return new Promise<Attachment>((resolve, reject) => {
    const form = new FormData();
    form.append("file", file);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api${path}`);
    xhr.responseType = "json";
    xhr.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) onProgress?.(Math.min(1, event.loaded / event.total));
    });
    xhr.addEventListener("load", () => {
      const data = xhr.response as Attachment | { error?: string } | null;
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(1);
        resolve(data as Attachment);
      } else reject(new ApiError(xhr.status, data && "error" in data ? data.error || "Не вдалося виконати запит." : "Не вдалося виконати запит."));
    });
    xhr.addEventListener("error", () => reject(new ApiError(0, "Не вдалося з’єднатися із сервером.")));
    xhr.send(form);
  });
}

export const api = {
  me: () => request<CurrentUser>("/auth/me"),
  login: (code: string) => request<CurrentUser>("/auth/login", json("POST", { code })),
  telegramLogin: (initData: string) => request<CurrentUser>("/auth/telegram", json("POST", { initData })),
  logout: () => request<{ ok: boolean }>("/auth/logout", { method: "POST" }),
  createBrowserLink: () => request<{ code: string }>("/auth/browser-link", { method: "POST" }),
  redeemBrowserLink: (code: string) => request<{ ok: boolean }>("/auth/browser-redeem", json("POST", { code })),
  users: () => request<User[]>("/users"),
  createUser: (values: { name: string; role: Exclude<Role, "ADMIN">; phone?: string | null; foreman?: boolean }) => request<User>("/users", json("POST", values)),
  updateUser: (id: string, values: Partial<Pick<User, "name" | "phone" | "foreman" | "active"> & { role: Exclude<Role, "ADMIN"> }> & { expectedUpdatedAt?: string }) => request<User>(`/users/${id}`, json("PATCH", values)),
  revokeSessions: (id: string) => request<{ ok: boolean }>(`/users/${id}/sessions/revoke`, { method: "POST" }),
  reissueKey: (id: string) => request<{ keyCode: string }>(`/users/${id}/key-code/reissue`, { method: "POST" }),
  telegramLink: () => request<{ url: string }>("/telegram/link", { method: "POST" }),
  unlinkTelegram: (id: string) => request<{ ok: boolean }>(`/users/${id}/telegram`, { method: "DELETE" }),
  googleStatus: () => request<GoogleDriveStatus>("/google/status"),
  googleConnect: (returnPath: string, telegram: boolean) => request<{ url: string }>("/google/oauth/start", json("POST", { returnPath, telegram })),
  googleDisconnect: () => request<{ ok: boolean }>("/google/account", { method: "DELETE" }),
  googleFiles: (section: "mine" | "shared", folderId?: string, search?: string, pageToken?: string) => request<{ files: GoogleDriveFile[]; nextPageToken: string | null }>(`/google/files?${new URLSearchParams({ section, ...(folderId ? { folderId } : {}), ...(search ? { search } : {}), ...(pageToken ? { pageToken } : {}) })}`),
  googleThumbnailUrl: (fileId: string) => `/api/google/files/${encodeURIComponent(fileId)}/thumbnail`,
  googleImport: (projectId: string, requestId: string, confidential: boolean, files: Pick<GoogleDriveFile, "id" | "name">[]) => request<{ jobs: GoogleImportJob[] }>("/google/imports", json("POST", { projectId, requestId, confidential, files: files.map(({ id, name }) => ({ id, name })) })),
  googleImports: (projectId: string) => request<GoogleImportJob[]>(`/google/imports?projectId=${encodeURIComponent(projectId)}`),
  googleCancelImport: (id: string) => request<{ ok: boolean }>(`/google/imports/${id}/cancel`, { method: "POST" }),
  googleRetryImport: (id: string) => request<{ ok: boolean }>(`/google/imports/${id}/retry`, { method: "POST" }),
  employees: () => request<Employee[]>("/employees"),
  employeeAbsences: () => request<EmployeeAbsence[]>("/employee-absences"),
  createEmployeeAbsence: (value: Pick<EmployeeAbsence, "employeeId" | "reason" | "start" | "end">) => request<EmployeeAbsence>("/employee-absences", json("POST", value)),
  updateEmployeeAbsence: (id: string, value: Pick<EmployeeAbsence, "employeeId" | "reason" | "start" | "end">) => request<EmployeeAbsence>(`/employee-absences/${id}`, json("PUT", value)),
  deleteEmployeeAbsence: (id: string) => request<{ ok: boolean }>(`/employee-absences/${id}`, { method: "DELETE" }),
  vehicleAbsences: () => request<VehicleAbsence[]>("/vehicle-absences"),
  createVehicleAbsence: (value: Pick<VehicleAbsence, "vehicleId" | "reason" | "start" | "end">) => request<VehicleAbsence>("/vehicle-absences", json("POST", value)),
  updateVehicleAbsence: (id: string, value: Pick<VehicleAbsence, "vehicleId" | "reason" | "start" | "end">) => request<VehicleAbsence>(`/vehicle-absences/${id}`, json("PUT", value)),
  deleteVehicleAbsence: (id: string) => request<{ ok: boolean }>(`/vehicle-absences/${id}`, { method: "DELETE" }),
  workTypes: () => request<WorkType[]>("/work-types"),
  createWorkType: (name: string) => request<WorkType>("/work-types", json("POST", { name })),
  updateWorkType: (id: string, values: Partial<Pick<WorkType, "name" | "active">> & { expected?: Pick<WorkType, "name" | "active"> }) => request<WorkType>(`/work-types/${id}`, json("PATCH", values)),
  vehicles: () => request<Vehicle[]>("/vehicles"),
  createVehicle: (name: string, registration: string) => request<Vehicle>("/vehicles", json("POST", { name, registration })),
  updateVehicle: (id: string, values: Partial<Pick<Vehicle, "name" | "registration" | "active">> & { expected?: Pick<Vehicle, "name" | "registration" | "active"> }) => request<Vehicle>(`/vehicles/${id}`, json("PATCH", values)),
  projects: (scope: "own" | "schedule" | "archive" = "own") => request<ProjectRow[]>(`/projects?scope=${scope}`),
  schedule: () => request<ScheduleRow[]>("/projects?scope=schedule"),
  project: (id: string) => request<ProjectDetail>(`/projects/${id}`),
  createProject: (values: ProjectValues) => request<Project>("/projects", json("POST", values)),
  updateProject: (id: string, values: Partial<ProjectValues> & { expectedUpdatedAt?: string }) => request<Project>(`/projects/${id}`, json("PATCH", values)),
  archiveProject: (id: string) => request<{ ok: boolean }>(`/projects/${id}/archive`, { method: "POST" }),
  purgeArchivedProject: (id: string) => request<{ removed: number }>(`/archive/${id}`, { method: "DELETE" }),
  clearArchive: () => request<{ removed: number }>("/archive", { method: "DELETE" }),
  confirmProject: (id: string) => request<{ ok: boolean; confirmedAt: string }>(`/projects/${id}/confirm`, { method: "POST" }),
  removePlan: (id: string) => request<{ ok: boolean }>(`/projects/${id}/planning`, { method: "DELETE" }),
  savePlan: (id: string, plan: Plan) => request<{ ok: boolean; conflicts: Conflicts }>(`/projects/${id}/planning`, json("PUT", plan)),
  availability: (id: string, start: string, end: string) => request<Availability>(`/projects/${id}/availability?${new URLSearchParams({ start, end })}`),
  attachments: (id: string) => request<Attachment[]>(`/projects/${id}/attachments`),
  upload: (id: string, file: File, onProgress?: (progress: number) => void) => uploadFile(`/projects/${id}/attachments`, file, onProgress),
  attachmentUrl: (id: string, fileId: string) => `/api/projects/${id}/attachments/${fileId}`,
  attachmentsArchiveUrl: (id: string) => `/api/projects/${id}/attachments-download`,
  updateAttachment: (id: string, fileId: string, name: string, expectedName: string) => request<Attachment>(`/projects/${id}/attachments/${fileId}`, json("PATCH", { name, expectedName })),
  deleteAttachment: (id: string, fileId: string) => request<{ ok: boolean }>(`/projects/${id}/attachments/${fileId}`, { method: "DELETE" }),
  saveConfidential: (id: string, values: { cost: number | null; comment: string | null; expectedUpdatedAt: string | null }) => request<ConfidentialInformation>(`/projects/${id}/confidential`, json("PUT", values)),
  uploadConfidential: (id: string, file: File, onProgress?: (progress: number) => void) => uploadFile(`/projects/${id}/confidential/attachments`, file, onProgress),
  confidentialAttachmentUrl: (id: string, fileId: string) => `/api/projects/${id}/confidential/attachments/${fileId}`,
  confidentialAttachmentsArchiveUrl: (id: string) => `/api/projects/${id}/confidential/attachments-download`,
  deleteConfidentialAttachment: (id: string, fileId: string) => request<{ ok: boolean }>(`/projects/${id}/confidential/attachments/${fileId}`, { method: "DELETE" }),
  audit: () => request<AuditEntry[]>("/audit"),
  notifications: () => request<Notification[]>("/notifications"),
  markRead: (id: string) => request<{ id: string }>(`/notifications/${id}/read`, { method: "POST" }),
  markAllNotificationsRead: () => request<{ updated: number; readAt: string }>("/notifications/read-all", { method: "POST" }),
  clearNotifications: () => request<{ removed: number }>("/notifications", { method: "DELETE" }),
};
