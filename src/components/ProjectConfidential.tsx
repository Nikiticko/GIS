import { useEffect, useState } from "react";
import { type ConfidentialInformation, type GoogleDriveFile } from "@/lib/api";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ProjectAttachments } from "@/components/ProjectAttachments";

export interface ConfidentialChanges {
  values: { cost: number | null; comment: string | null; expectedUpdatedAt: string | null } | null;
  files: File[];
  driveFiles: GoogleDriveFile[];
  deletedAttachmentIds: string[];
  valid: boolean;
}

export function ProjectConfidential({ projectId, information, busy, attachmentUrl, archiveUrl, onChanges, activeAttachmentId, onOpenAttachment, onReplaceAttachment, onCloseAttachment }: {
  projectId: string;
  information: ConfidentialInformation;
  busy: boolean;
  attachmentUrl: (projectId: string, attachmentId: string) => string;
  archiveUrl: (projectId: string) => string;
  onChanges: (changes: ConfidentialChanges) => void;
  activeAttachmentId?: string | null;
  onOpenAttachment?: (attachmentId: string) => void;
  onReplaceAttachment?: (attachmentId: string) => void;
  onCloseAttachment?: () => void;
}) {
  const [cost, setCost] = useState(information.cost ?? "");
  const [comment, setComment] = useState(information.comment ?? "");
  const [files, setFiles] = useState<{ id: string; file: File }[]>([]);
  const [driveFiles, setDriveFiles] = useState<GoogleDriveFile[]>([]);
  const [deletedAttachmentIds, setDeletedAttachmentIds] = useState<string[]>([]);
  const costValue = cost.trim() ? Number(cost) : null;
  const invalidCost = costValue !== null && (!Number.isFinite(costValue) || costValue < 0 || costValue > 999999999999.99);
  const fieldsChanged = cost !== (information.cost ?? "") || comment !== (information.comment ?? "");
  useEffect(() => {
    onChanges({ values: fieldsChanged ? { cost: costValue, comment: comment.trim() || null, expectedUpdatedAt: null } : null, files: files.map((item) => item.file), driveFiles, deletedAttachmentIds, valid: !invalidCost });
  }, [cost, comment, costValue, deletedAttachmentIds, driveFiles, fieldsChanged, files, invalidCost, onChanges]);
  return <section className="confidential-section">
    <div className="confidential-divider"><span>Конфіденційна інформація</span></div>
    <div className="form-stack">
      <label>Вартість робіт (грн)<Input type="number" min="0" max="999999999999.99" step="0.01" value={cost} placeholder="Не вказано" readOnly={!information.canEdit} disabled={busy} onChange={(event) => setCost(event.target.value)} /></label>
      <label>Коментар<Textarea value={comment} maxLength={10000} placeholder="Не вказано" readOnly={!information.canEdit} disabled={busy} onChange={(event) => setComment(event.target.value)} /></label>
    </div>
    <ProjectAttachments attachments={information.attachments} projectId={projectId} title="Вкладення" emptyText="Конфіденційних файлів немає." canAdd={information.canEdit} canDelete={() => information.canEdit} canRename={false} busy={busy} attachmentUrl={attachmentUrl} archiveUrl={archiveUrl} onUpload={async () => undefined} onRename={async () => undefined} onDelete={async () => undefined} pendingFiles={information.canEdit ? files : undefined} onPendingFilesChange={information.canEdit ? setFiles : undefined} pendingGoogleFiles={information.canEdit ? driveFiles : undefined} onPendingGoogleChange={information.canEdit ? setDriveFiles : undefined} pendingDeleteIds={information.canEdit ? deletedAttachmentIds : undefined} onPendingDeleteChange={information.canEdit ? setDeletedAttachmentIds : undefined} activeAttachmentId={activeAttachmentId} onOpenAttachment={onOpenAttachment} onReplaceAttachment={onReplaceAttachment} onCloseAttachment={onCloseAttachment} />
  </section>;
}
