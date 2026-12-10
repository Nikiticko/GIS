import { useState } from "react";
import { type Attachment, type ConfidentialInformation } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ProjectAttachments } from "@/components/ProjectAttachments";

export function ProjectConfidential({ projectId, information, busy, attachmentUrl, onSave, onDelete }: {
  projectId: string;
  information: ConfidentialInformation;
  busy: boolean;
  attachmentUrl: (projectId: string, attachmentId: string) => string;
  onSave: (values: { cost: number | null; comment: string | null; expectedUpdatedAt: string | null } | null, files: File[]) => Promise<void>;
  onDelete: (attachment: Attachment) => Promise<void>;
}) {
  const [cost, setCost] = useState(information.cost ?? "");
  const [comment, setComment] = useState(information.comment ?? "");
  const [files, setFiles] = useState<File[]>([]);
  const costValue = cost.trim() ? Number(cost) : null;
  const invalidCost = costValue !== null && (!Number.isFinite(costValue) || costValue < 0 || costValue > 999999999999.99);
  const fieldsChanged = cost !== (information.cost ?? "") || comment !== (information.comment ?? "");
  return <section className="confidential-section">
    <div className="confidential-divider"><span>Конфіденційна інформація</span></div>
    <div className="form-stack">
      <label>Вартість робіт (грн)<Input type="number" min="0" max="999999999999.99" step="0.01" value={cost} placeholder="Не вказано" readOnly={!information.canEdit} disabled={busy} onChange={(event) => setCost(event.target.value)} /></label>
      <label>Коментар<Textarea value={comment} maxLength={10000} placeholder="Не вказано" readOnly={!information.canEdit} disabled={busy} onChange={(event) => setComment(event.target.value)} /></label>
    </div>
    <ProjectAttachments attachments={information.attachments} projectId={projectId} title="Вкладення" emptyText="Конфіденційних файлів немає." canAdd={information.canEdit} canDelete={() => information.canEdit} canRename={false} busy={busy} attachmentUrl={attachmentUrl} onUpload={async () => undefined} onRename={async () => undefined} onDelete={onDelete} pendingFiles={information.canEdit ? files : undefined} onPendingFilesChange={information.canEdit ? setFiles : undefined} />
    {information.canEdit && <Button type="button" variant="outline" disabled={busy || invalidCost || (!fieldsChanged && !files.length)} onClick={() => void onSave(fieldsChanged ? { cost: costValue, comment: comment.trim() || null, expectedUpdatedAt: information.updatedAt } : null, files)}>Зберегти конфіденційні дані</Button>}
  </section>;
}
