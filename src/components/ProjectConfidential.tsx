import { useEffect, useState } from "react";
import { type Attachment, type ConfidentialInformation } from "@/lib/api";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ProjectAttachments } from "@/components/ProjectAttachments";

export interface ConfidentialChanges {
  values: { cost: number | null; comment: string | null; expectedUpdatedAt: string | null } | null;
  files: File[];
  valid: boolean;
}

export function ProjectConfidential({ projectId, information, busy, attachmentUrl, onChanges, onDelete }: {
  projectId: string;
  information: ConfidentialInformation;
  busy: boolean;
  attachmentUrl: (projectId: string, attachmentId: string) => string;
  onChanges: (changes: ConfidentialChanges) => void;
  onDelete: (attachment: Attachment) => Promise<void>;
}) {
  const [cost, setCost] = useState(information.cost ?? "");
  const [comment, setComment] = useState(information.comment ?? "");
  const [files, setFiles] = useState<File[]>([]);
  const costValue = cost.trim() ? Number(cost) : null;
  const invalidCost = costValue !== null && (!Number.isFinite(costValue) || costValue < 0 || costValue > 999999999999.99);
  const fieldsChanged = cost !== (information.cost ?? "") || comment !== (information.comment ?? "");
  useEffect(() => {
    onChanges({ values: fieldsChanged ? { cost: costValue, comment: comment.trim() || null, expectedUpdatedAt: information.updatedAt } : null, files, valid: !invalidCost });
  }, [cost, comment, costValue, fieldsChanged, files, information.updatedAt, invalidCost, onChanges]);
  return <section className="confidential-section">
    <div className="confidential-divider"><span>Конфіденційна інформація</span></div>
    <div className="form-stack">
      <label>Вартість робіт (грн)<Input type="number" min="0" max="999999999999.99" step="0.01" value={cost} placeholder="Не вказано" readOnly={!information.canEdit} disabled={busy} onChange={(event) => setCost(event.target.value)} /></label>
      <label>Коментар<Textarea value={comment} maxLength={10000} placeholder="Не вказано" readOnly={!information.canEdit} disabled={busy} onChange={(event) => setComment(event.target.value)} /></label>
    </div>
    <ProjectAttachments attachments={information.attachments} projectId={projectId} title="Вкладення" emptyText="Конфіденційних файлів немає." canAdd={information.canEdit} canDelete={() => information.canEdit} canRename={false} busy={busy} attachmentUrl={attachmentUrl} onUpload={async () => undefined} onRename={async () => undefined} onDelete={onDelete} pendingFiles={information.canEdit ? files : undefined} onPendingFilesChange={information.canEdit ? setFiles : undefined} />
  </section>;
}
