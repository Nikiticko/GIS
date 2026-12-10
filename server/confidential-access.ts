export type ConfidentialActor = { id: string; role: string; confidentialAccess: boolean };
export type ConfidentialProject = { creatorId: string; archivedAt: Date | string | null };

export function confidentialAccess(actor: ConfidentialActor, project: ConfidentialProject, canViewProject: boolean) {
  if (!canViewProject) return { canView: false, canEdit: false };
  const creator = actor.role === "MANAGER" && project.creatorId === actor.id;
  return { canView: creator || actor.confidentialAccess, canEdit: creator && !project.archivedAt };
}
