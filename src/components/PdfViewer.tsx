import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import workerSrc from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { Button } from "@/components/ui/button";

export function PdfViewer({ url }: { url: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const documentRef = useRef<PDFDocumentProxy | null>(null);
  const renderRef = useRef<RenderTask | null>(null);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async (attempt = 0) => {
      try {
        const pdfjs = await import("pdfjs-dist");
        pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;
        const pdf = await pdfjs.getDocument({ url, withCredentials: true }).promise;
        if (!active) { void pdf.destroy(); return; }
        documentRef.current = pdf;
        setPages(pdf.numPages);
      } catch {
        if (active && attempt < 5 && url.split("?")[0].endsWith("/preview")) timer = setTimeout(() => void load(attempt + 1), 2_000);
        else if (active) setError("Не вдалося відкрити PDF.");
      }
    };
    void load();
    return () => { active = false; if (timer) clearTimeout(timer); renderRef.current?.cancel(); if (documentRef.current) void documentRef.current.destroy(); documentRef.current = null; };
  }, [url]);

  useEffect(() => {
    const pdf = documentRef.current;
    if (!pdf || !canvas.current) return;
    let active = true;
    renderRef.current?.cancel();
    void pdf.getPage(page).then(async (pdfPage) => {
      if (!active || !canvas.current) return;
      const base = pdfPage.getViewport({ scale: 1 });
      const pageContainer = canvas.current.parentElement;
      const availableWidth = Math.max(1, (pageContainer?.clientWidth ?? 900) - 32);
      const availableHeight = Math.max(1, (pageContainer?.clientHeight ?? 700) - 32);
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
      const fitScale = Math.min(availableWidth / base.width, availableHeight / base.height);
      const viewport = pdfPage.getViewport({ scale: fitScale * pixelRatio });
      canvas.current.width = Math.floor(viewport.width);
      canvas.current.height = Math.floor(viewport.height);
      canvas.current.style.width = `${Math.floor(viewport.width / pixelRatio)}px`;
      canvas.current.style.height = `${Math.floor(viewport.height / pixelRatio)}px`;
      const context = canvas.current.getContext("2d");
      if (!context) return;
      renderRef.current = pdfPage.render({ canvasContext: context, viewport });
      await renderRef.current.promise;
    }).catch((reason) => { if (active && reason?.name !== "RenderingCancelledException") setError("Не вдалося відобразити сторінку PDF."); });
    return () => { active = false; renderRef.current?.cancel(); };
  }, [page, pages]);

  if (error) return <div className="document-preview-message">{error}</div>;
  return <div className="pdf-document-viewer">
    <div className="pdf-document-page"><canvas ref={canvas} /></div>
    <div className="pdf-document-controls">
      <Button type="button" variant="secondary" size="icon" disabled={page <= 1} aria-label="Попередня сторінка" onClick={() => setPage((value) => value - 1)}><ChevronLeft /></Button>
      <span>{pages ? `${page} з ${pages}` : "Завантаження PDF…"}</span>
      <Button type="button" variant="secondary" size="icon" disabled={!pages || page >= pages} aria-label="Наступна сторінка" onClick={() => setPage((value) => value + 1)}><ChevronRight /></Button>
    </div>
  </div>;
}
