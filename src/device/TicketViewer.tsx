import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy, PDFDocumentLoadingTask, RenderTask } from "pdfjs-dist";
import { Icon } from "../Icon";
import { tr } from "../i18n";
import { readFile } from "./vault";
import { verify, ResponseError, type Saved, type Ticket } from "./pack";
import { Sheet } from "./Review";

// Draw one page at a time. No plugin, link, document navigation or executable
// PDF action. A boarding pass never gets an address in the HTTP cache.
export function TicketViewer({ saved, ticket, close }: { saved: Saved; ticket: Ticket; close: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [pdf, load] = useState<PDFDocumentProxy>();
  const [page, go] = useState(1),
    [zoom, resize] = useState(1);
  const [error, warn] = useState(""),
    [ready, show] = useState(false);
  const failed = () => tr("No se puede abrir este billete.");
  const [read, enableText] = useState(false);
  const [text, setText] = useState<{ page: number; content: string }>();
  useEffect(() => {
    if (!read || !ready || !pdf) return;
    let active = true;
    const write = (content: string) => {
      if (active) setText({ page, content });
    };
    void pdf
      .getPage(page)
      .then((p) => p.getTextContent())
      .then(({ items }) => {
        const lines = items.map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : " ") : ""));
        write(lines.join("").trim());
      })
      .catch(() => write(""));
    return () => {
      active = false;
    };
  }, [read, ready, pdf, page]);
  useEffect(() => {
    const el = canvas.current!;
    const ctl = new AbortController();
    const { signal } = ctl;
    let task: PDFDocumentLoadingTask | undefined;
    const open = async () => {
      if (navigator.onLine)
        await verify(saved.profile.scope, signal).catch((e) => {
          if (!(e instanceof TypeError) && !(e instanceof ResponseError && e.status >= 500)) throw e;
        });
      const data = await readFile(saved.key, saved.record, saved.pack.tickets.indexOf(ticket), ticket.ref);
      signal.throwIfAborted();
      if (ticket.mime === "application/pdf") {
        const src = "/device-pdf.mjs";
        const lib = (await import(/* @vite-ignore */ src)) as typeof import("pdfjs-dist");
        signal.throwIfAborted();
        lib.GlobalWorkerOptions.workerSrc = "/device-pdf-worker.mjs";
        task = lib.getDocument({
          data: new Uint8Array(data),
          useWorkerFetch: false,
          useWasm: false,
          enableXfa: false,
          maxImageSize: 16_777_216,
          canvasMaxAreaInBytes: 32 * 1024 * 1024,
          verbosity: 0,
        });
        const doc = await task.promise;
        if (!signal.aborted) load(doc);
        return;
      }
      const bitmap = await createImageBitmap(new Blob([data], { type: ticket.mime }));
      try {
        signal.throwIfAborted();
        const scale = Math.min(1, 3000 / Math.max(bitmap.width, bitmap.height));
        el.width = Math.max(1, Math.round(bitmap.width * scale));
        el.height = Math.max(1, Math.round(bitmap.height * scale));
        el.getContext("2d")!.drawImage(bitmap, 0, 0, el.width, el.height);
        show(true);
      } finally {
        bitmap.close();
      }
    };
    open().catch((e) => {
      if (!signal.aborted) warn(e instanceof Error && e.name === "Error" ? e.message : failed());
    });
    return () => {
      ctl.abort();
      void task?.destroy().catch(() => {});
      el.width = el.height = 0;
    };
  }, [ticket, saved]);
  useEffect(() => {
    if (!pdf) return;
    const el = canvas.current!;
    let dead = false,
      task: RenderTask | undefined;
    show(false);
    void pdf
      .getPage(page)
      .then(async (p) => {
        if (dead) return;
        const base = p.getViewport({ scale: 1 });
        const viewport = p.getViewport({ scale: Math.min(2560 / base.width, 3000 / base.height) });
        el.width = Math.max(1, Math.ceil(viewport.width));
        el.height = Math.max(1, Math.ceil(viewport.height));
        task = p.render({ canvas: el, viewport });
        await task.promise;
        p.cleanup();
        if (!dead) show(true);
      })
      .catch(() => {
        if (!dead) warn(failed());
      });
    return () => {
      dead = true;
      task?.cancel();
    };
  }, [pdf, page]);
  const pages = pdf?.numPages ?? 1;
  return (
    <Sheet title={ticket.name} close={close}>
      <div className="dv-ticket-tools">
        <div className="dv-actions">
          <button
            className="round"
            disabled={zoom === 1}
            onClick={() => resize(zoom - 0.5)}
            aria-label={tr("Alejar")}
          >
            <Icon name="minus" />
          </button>
          <output>{zoom * 100}%</output>
          <button
            className="round"
            disabled={zoom === 3}
            onClick={() => resize(zoom + 0.5)}
            aria-label={tr("Acercar")}
          >
            <Icon name="plus" />
          </button>
        </div>
        {pages > 1 && (
          <div className="dv-actions">
            <button
              className="round prev"
              aria-label={tr("Página anterior")}
              onClick={() => go(page - 1)}
              disabled={page <= 1}
            >
              <Icon name="chevron" />
            </button>
            <output>
              {page} / {pages}
            </output>
            <button
              className="round"
              aria-label={tr("Página siguiente")}
              onClick={() => go(page + 1)}
              disabled={page >= pages}
            >
              <Icon name="chevron" />
            </button>
          </div>
        )}
      </div>
      {ticket.previous && <p className="caution">{tr("Anterior al cambio")}</p>}
      {error ? <p role="alert">{error}</p> : !ready && <p role="status">{tr("Abriendo billete…")}</p>}
      <div
        className="dv-ticket-stage"
        hidden={!ready || !!error}
        tabIndex={0}
        aria-label={ticket.name}
        role="region"
      >
        <canvas role="img" ref={canvas} aria-label={ticket.name} style={{ width: zoom * 100 + "%" }} />
      </div>
      {pdf && ready && !error && (
        <details key={page} className="dv-ticket-text" onToggle={(e) => enableText(e.currentTarget.open)}>
          <summary>{tr("Texto de esta página")}</summary>
          <p dir="auto" role="status">
            {text?.page === page
              ? text.content || tr("Esta página no tiene texto legible.")
              : tr("Abriendo billete…")}
          </p>
        </details>
      )}
    </Sheet>
  );
}
