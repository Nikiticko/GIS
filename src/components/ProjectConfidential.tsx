import { useState } from "react";
import { type Attachment, type ConfidentialInformation } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ProjectAttachments } from "@/components/ProjectAttachments";

export function ProjectConfidential({ projectId, information, busy, attachmentUrl, onSave, onUpload, onDelete }: {
  projectId: string;
  information: ConfidentialInformation;
  busy: boolean;
  attachmentUrl: (projectId: string, attachmentId: string) => string;
  onSave: (values: { cost: number | null; comment: string | null; expectedUpdatedAt: string | null }) => Promise<void>;
  onUpload: (files: File[]) => Promise<void>;
  onDelete: (attachment: Attachment) => Promise<void>;
}) {
  const [cost, setCost] = useState(information.cost ?? "");
  const [comment, setComment] = useState(information.comment ?? "");
  const costValue = cost.trim() ? Number(cost) : null;
  const invalidCost = costValue !== null && (!Number.isFinite(costValue) || costValue < 0 || costValue > 999999999999.99);
  const changed = cost !== (information.cost ?? "") || comment !== (information.comment ?? "");
  return <section className="confidential-section">
    <div className="confidential-divider"><span>Конфіденційна інформація</span></div>
    <div className="form-stack">
      <label>Вартість робіт (грн)<Input type="number" min="0" max="999999999999.99" step="0.01" value={cost} readOnly={!information.canEdit} disabled={busy} onChange={(event) => setCost(event.target.value)} /></label>
      <label>Коментар<Textarea value={comment} maxLength={10000} readOnly={!information.canEdit} disabled={busy} onChange={(event) => setComment(event.target.value)} /></label>
      {information.canEdit && <Button type="button" variant="outline" disabled={busy || invalidCost || !changed} onClick={() => void onSave({ cost: costValue, comment: comment.trim() || null, expectedUpdatedAt: information.updatedAt })}>Зберегти конфіденційні дані</Button>}
    </div>
    <ProjectAttachments attachments={information.attachments} projectId={projectId} title="Вкладення" emptyText="Конфіденційних файлів немає." canAdd={information.canEdit} canDelete={() => information.canEdit} canRename={false} busy={busy} attachmentUrl={attachmentUrl} onUpload={onUpload} onRename={async () => undefined} onDelete={onDelete} />
  </section>;
}
