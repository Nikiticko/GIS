import { useEffect, useRef, useState } from "react";
import { api, type GoogleImportJob } from "@/lib/api";
import { Button } from "@/components/ui/button";

export function GoogleImportProgress({ projectId, onCompleted }: { projectId: string | null; onCompleted?: () => void }) {
  const [jobs, setJobs] = useState<GoogleImportJob[]>([]);
  const [error, setError] = useState("");
  const completedIds = useRef(new Set<string>());
  const onCompletedRef = useRef(onCompleted);
  onCompletedRef.current = onCompleted;
  useEffect(() => {
    if (!projectId) { setJobs([]); return; }
    completedIds.current.clear();
    let alive = true;
    const refresh = async () => {
      try {
        const next = await api.googleImports(projectId);
        if (!alive) return;
        setJobs(next);
        setError("");
        const completed = next.filter((job) => job.status === "DONE" && !completedIds.current.has(job.id));
        for (const job of completed) completedIds.current.add(job.id);
        if (completed.length) onCompletedRef.current?.();
      } catch (reason) { if (alive) setError(reason instanceof Error ? reason.message : "Не вдалося оновити імпорт."); }
    };
    void refresh();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, 1000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [projectId]);
  if (!projectId || (!jobs.length && !error)) return null;
  return <section className="google-imports" aria-live="polite"><strong>Імпорт із Google Drive</strong>{error && <p role="alert">{error}</p>}{jobs.map((job) => <div className="google-import-row" key={job.id}><span>{job.name} · {job.status === "PENDING" ? "Очікує" : job.status === "RUNNING" ? job.size ? `${Math.min(100, Math.round(job.bytesLoaded / job.size * 100))}%` : `${(job.bytesLoaded / 1024 / 1024).toFixed(1)} МБ` : job.status === "DONE" ? "Готово" : job.status === "CANCELED" ? "Скасовано" : job.error || "Помилка"}</span><div>{["PENDING", "RUNNING"].includes(job.status) && <Button type="button" variant="outline" size="sm" onClick={() => void api.googleCancelImport(job.id).then(() => setJobs((current) => current.map((item) => item.id === job.id ? { ...item, status: "CANCELED" } : item))).catch((reason) => setError(reason instanceof Error ? reason.message : "Помилка скасування."))}>Скасувати</Button>}{["FAILED", "CANCELED"].includes(job.status) && <Button type="button" variant="outline" size="sm" onClick={() => void api.googleRetryImport(job.id).then(() => setJobs((current) => current.map((item) => item.id === job.id ? { ...item, status: "PENDING", error: null } : item))).catch((reason) => setError(reason instanceof Error ? reason.message : "Помилка повтору."))}>Повторити</Button>}</div></div>)}</section>;
}
