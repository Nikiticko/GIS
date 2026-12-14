import { useEffect, useRef } from "react";
import { api } from "@/lib/api";

export function GoogleImportProgress({ projectId, onCompleted }: { projectId: string | null; onCompleted?: () => void }) {
  const completedIds = useRef(new Set<string>());
  const onCompletedRef = useRef(onCompleted);
  onCompletedRef.current = onCompleted;
  useEffect(() => {
    if (!projectId) return;
    completedIds.current.clear();
    let alive = true;
    const refresh = async () => {
      try {
        const next = await api.googleImports(projectId);
        if (!alive) return;
        const completed = next.filter((job) => job.status === "DONE" && !completedIds.current.has(job.id));
        for (const job of completed) completedIds.current.add(job.id);
        if (completed.length) onCompletedRef.current?.();
      } catch { /* A later poll will retry. */ }
    };
    void refresh();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, 1000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [projectId]);
  return null;
}
