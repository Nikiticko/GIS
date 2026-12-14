import { useEffect, useRef, useState } from "react";
import { api, type GoogleImportJob } from "@/lib/api";
import { Button } from "@/components/ui/button";

export function GoogleImportProgress({ projectId, onCompleted, floating = false }: { projectId: string | null; onCompleted?: () => void; floating?: boolean }) {
  const [jobs, setJobs] = useState<GoogleImportJob[]>([]);
  const [error, setError] = useState("");
  const [retrying, setRetrying] = useState<string | null>(null);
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
      } catch (reason) { if (alive) setError(reason instanceof Error ? reason.message : "Не вдалося перевірити імпорт."); }
    };
    void refresh();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, 1000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [projectId]);
  async function retry(id: string) {
    setRetrying(id); setError("");
    try {
      await api.googleRetryImport(id);
      setJobs((current) => current.map((job) => job.id === id ? { ...job, status: "PENDING", error: null } : job));
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Не вдалося повторити імпорт."); }
    finally { setRetrying(null); }
  }
  const failed = jobs.filter((job) => job.status === "FAILED");
  if (!projectId || (!failed.length && !error)) return null;
  return <section className={`google-import-errors${floating ? " google-import-errors-floating" : ""}`} role="alert" aria-live="assertive">
    <strong>Не вдалося імпортувати {failed.length === 1 ? "файл" : "файли"} з Google Drive</strong>
    {error && <p>{error}</p>}
    {failed.map((job) => <div className="google-import-error" key={job.id}><span><b>{job.name}</b>{job.error && <> · {job.error}</>}</span><Button type="button" size="sm" variant="outline" disabled={retrying !== null} onClick={() => void retry(job.id)}>{retrying === job.id ? "Повторюємо…" : "Повторити"}</Button></div>)}
  </section>;
}
