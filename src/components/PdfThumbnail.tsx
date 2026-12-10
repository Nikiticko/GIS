import { useEffect, useRef, useState } from "react";
import workerSrc from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";

export function PdfThumbnail({ url }: { url: string }) {
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const element = root.current;
    if (!element || typeof IntersectionObserver === "undefined") { setVisible(true); return; }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) { setVisible(true); observer.disconnect(); }
    }, { rootMargin: "120px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || !canvas.current) return;
    let active = true;
    let document: PDFDocumentProxy | null = null;
    let render: RenderTask | null = null;
    void import("pdfjs-dist").then((pdfjs) => {
      pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;
      return fetch(url, { credentials: "same-origin" }).then(async (response) => {
        if (!response.ok) throw new Error("PDF unavailable");
        return pdfjs.getDocument({ data: await response.arrayBuffer() }).promise;
      });
    }).then(async (pdf) => {
      document = pdf;
      const page = await pdf.getPage(1);
      if (!active || !canvas.current) return;
      const base = page.getViewport({ scale: 1 });
      const width = Math.max(root.current?.clientWidth ?? 180, 120);
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
      const viewport = page.getViewport({ scale: width / base.width * pixelRatio });
      canvas.current.width = Math.floor(viewport.width);
      canvas.current.height = Math.floor(viewport.height);
      const context = canvas.current.getContext("2d");
      if (!context) throw new Error("Canvas unavailable");
      render = page.render({ canvasContext: context, viewport });
      await render.promise;
      if (active) setReady(true);
    }).catch(() => undefined);
    return () => { active = false; render?.cancel(); if (document) void document.destroy(); };
  }, [url, visible]);

  return <div ref={root} className={`pdf-thumbnail${ready ? " is-ready" : ""}`} aria-hidden="true">
    <canvas ref={canvas} />
    {!ready && <span>PDF</span>}
  </div>;
}
