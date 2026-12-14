import { dialogState } from "./dialog";
import { tr, trn } from "./i18n";
import { showError, ensure, api, asBase64, asError } from "./client";
import { dialog, route, currentTrip, workspace } from "./workspace";
import { type ImportEntry, type Fields, type Draft } from "./model";
import { modal } from "./dialog";
import { pendingRows } from "./review";
import { button } from "./ui";
import { type ReactNode } from "react";
import { refresh } from "./navigation";
import { mailReceiptDialog } from "./mail";
import { detail } from "./booking";
import { addBooking } from "./booking-form";
import { renderInto } from "./dom";
interface BatchSource {
  name: string;
  size: number;
  sha: string;
}
interface BatchFile extends BatchSource {
  entries: number;
  issues: number;
  error: string;
  state: string;
  retryable: boolean;
  slot: number;
}
interface Batch {
  id: string;
  files: BatchFile[];
}
function batchButton(key: string, label: string) {
  return (
    <button type="button" data-batch={key}>
      {label}
    </button>
  );
}
export function batchBack(callback: () => Promise<void>) {
  dialogState().returnToFile = callback;
  renderInto(
    ensure(dialog.querySelector<HTMLElement>("[data-dialog-extra]")),
    <button type="button" data-batch-back="" onClick={() => callback().catch(showError)}>
      {tr("Volver al archivo")}
    </button>
  );
}
export async function pendingPage(page: number) {
  const { entries, more } = await api<{ entries: ImportEntry[]; more: boolean }>(
    route("/pending-imports?page=" + page)
  );
  modal(
    tr("Importaciones por revisar"),
    <>
      {pendingRows(entries)}
      <div className="actions">
        {page > 1 ? button("pending-page", tr("Anterior"), "", String(page - 1)) : ""}
        {more ? button("pending-page", tr("Siguiente"), "", String(page + 1)) : ""}
      </div>
    </>
  );
}
export function openBatchImports(initialFiles: File[] = []) {
  const member = currentTrip().me,
    tripId = currentTrip().id,
    base = route("/import-batches");
  let root: HTMLElement,
    batch: Batch,
    selected = new Map<string, File>(),
    warnings: string[] = [];
  const active = (node: HTMLElement) =>
    node?.isConnected && dialog.open && workspace.trip?.id === tripId && currentTrip().me === member;
  const key = (f: BatchSource) => JSON.stringify([f.name, f.size, f.sha]);
  const eligible = (f: BatchFile) => f.state === "waiting" || Boolean(f.retryable);
  const picker = (
    <label>
      {tr("Archivos del viaje")}
      <input type="file" accept=".pdf,.png,.jpg,.jpeg,.eml,.ics,.csv" multiple />
    </label>
  );
  const notice = () =>
    warnings.length ? (
      <ul>
        {warnings.map((w) => (
          <li key={w}>{w}</li>
        ))}
      </ul>
    ) : (
      ""
    );

  function screen(title: string, content: ReactNode, click: (action: string, node: HTMLElement) => Promise<void>) {
    async function runBatchAction(event: React.MouseEvent<HTMLElement>) {
      const node = event.currentTarget;
      if (!(event.target instanceof Element)) return;
      const target = event.target.closest<HTMLButtonElement>("button[data-batch]");
      if (!target || target.disabled) return;
      target.disabled = true;
      try {
        await click(target.dataset.batch!, node);
      } catch (error) {
        if (active(node)) showError(error);
      } finally {
        target.disabled = false;
      }
    }
    modal(
      title,
      <section data-batch-screen="" onClick={runBatchAction}>
        {content}
      </section>
    );
    root = ensure(dialog.querySelector<HTMLElement>("[data-batch-screen]"));
    return root;
  }

  async function choose(node: HTMLElement, resume: boolean, picked: File[] | null = null) {
    const input = ensure(node.querySelector<HTMLInputElement>("input[type=file]"));
    const incoming = picked ?? Array.from(input.files ?? []);
    if (!incoming.length || incoming.length > 50) throw new Error(tr("Selecciona entre uno y 50 archivos."));
    if (!crypto.subtle)
      throw new Error(tr("Para comprobar los archivos, abre TripPanel mediante HTTPS o en localhost."));
    warnings = [];
    const found = new Map<string, File>(),
      files: BatchSource[] = [];
    input.disabled = true;
    try {
      for (const file of incoming) {
        if (!active(node)) return;
        const ext = file.name.split(".").pop()!.toLowerCase();
        const limit = ["csv", "ics"].includes(ext) ? 512 * 1024 : 4 * 1024 * 1024;
        if (
          !/\.(pdf|png|jpe?g|eml|ics|csv)$/i.test(file.name) ||
          /[\\/\x00-\x1f\x7f]/.test(file.name) ||
          Array.from(file.name).length > 255 ||
          !file.size ||
          file.size > limit
        ) {
          warnings.push(tr("{name} · Formato, nombre o tamaño no admitido.", { name: file.name }));
          continue;
        }
        const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
        const desc = {
          name: file.name,
          size: file.size,
          sha: Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join(""),
        };
        if (resume && !batch.files.some((f) => key(f) === key(desc))) {
          warnings.push(tr("{name} · El archivo no coincide con el recibo.", { name: file.name }));
          continue;
        }
        if (!found.has(key(desc))) files.push(desc);
        found.set(key(desc), file);
      }
    } finally {
      input.disabled = false;
    }
    if (!active(node)) return;
    if (!files.length) throw new Error(warnings.join("\n"));
    if (!resume) {
      const result = await api<Batch>(base, { files });
      if (!active(node)) return;
      batch = result;
    }
    for (const f of batch.files.filter(eligible)) {
      if (found.has(key(f))) selected.set(key(f), found.get(key(f))!);
    }
    await send();
  }

  function fileRows() {
    return batch.files.map((f) => {
      const status =
        f.state === "ready"
          ? trn(f.entries, "1 entrada", "{n} entradas") + " · " + trn(f.issues, "1 incidencia", "{n} incidencias")
          : f.error || tr("Pendiente de envío");
      return (
        <li key={f.slot}>
          <strong>{f.name}</strong>
          <p>{status}</p>
          {f.state === "ready" ? batchButton("file-" + f.slot, tr("Ver entradas")) : ""}
        </li>
      );
    });
  }

  function overview() {
    const missing = batch.files.filter(eligible);
    const canSend = missing.some((f) => selected.has(key(f)));
    screen(
      tr("Recibo del lote"),
      <>
        {notice()}
        <ul>{fileRows()}</ul>
        {canSend ? batchButton("send", tr("Continuar envío")) : ""}
        {missing.length ? (
          <>
            <p>
              {tr(
                "Para retomar el lote, selecciona de nuevo los archivos pendientes con su nombre y contenido originales."
              )}
            </p>
            {picker}
            {batchButton("resume", tr("Retomar con estos archivos"))}
          </>
        ) : (
          ""
        )}
        {batchButton("recent", tr("Ver mis lotes"))}
      </>,
      async (action, node) => {
        if (action === "send") return send();
        if (action === "resume") return choose(node, true);
        if (action === "recent") return historyPage(1);
        return showFile(Number(action.slice(5)), node);
      }
    );
  }

  async function send() {
    let paused = false;
    const node = screen(
      tr("Preparando archivos"),
      <>
        <p role="status"></p>
        {batchButton("pause", tr("Pausar tras este archivo"))}
      </>,
      async () => {
        paused = true;
      }
    );
    try {
      for (const f of batch.files) {
        if (!active(node) || paused) break;
        const file = selected.get(key(f));
        if (!eligible(f) || !file) continue;
        ensure(node.querySelector<HTMLElement>('[role="status"]')).textContent = tr("{name} · {n} de {total}", {
          name: f.name,
          n: f.slot + 1,
          total: batch.files.length,
        });
        const encoded = await asBase64(file);
        if (!active(node)) break;
        const result = await api<BatchFile>(base + "/" + batch.id + "/" + f.slot, { file: encoded });
        Object.assign(f, result);
        if (!eligible(f)) selected.delete(key(f));
      }
    } catch (cause) {
      const error = asError(cause);
      if (active(node)) warnings.push(error.message);
    } finally {
      if (workspace.trip?.id === tripId && currentTrip().me === member) await refresh();
      if (active(node)) overview();
    }
  }

  async function showFile(slot: number, previous: HTMLElement) {
    const file = await api<{ name: string; items: Fields[] }>(base + "/" + batch.id + "/" + slot);
    if (!active(previous)) return;
    const states: Fields = {
      pending: tr("Por revisar"),
      saved: tr("Reserva guardada"),
      existing: tr("Ya en el viaje"),
      changed: tr("La fuente cambió. Se conserva la aportación anterior."),
      unavailable: tr("Borrador descartado o caducado."),
      mail: tr("Correo importado"),
    };
    screen(
      file.name,
      <>
        <ul>
          {file.items.map((item: Fields, i: number) => (
            <li key={i}>
              <strong>{item.label}</strong>
              <p>{item.error || states[item.state]}</p>
              {!item.error && item.state !== "unavailable" && (item.id || item.booking)
                ? batchButton(
                    String(i),
                    item.booking ? tr("Ver reserva") : item.state === "mail" ? tr("Ver correo") : tr("Revisar")
                  )
                : ""}
            </li>
          ))}
        </ul>
        {batchButton("back", tr("Volver al lote"))}
      </>,
      async (action, node) => {
        if (action === "back") return overview();
        const item = file.items[Number(action)];
        if (item.state === "mail") {
          if (!(await mailReceiptDialog(item.id, () => active(node)))) return;
        } else if (item.booking) {
          await refresh();
          if (!active(node)) return;
          detail(item.booking);
        } else {
          const prefix = /\.(csv|ics)$/i.test(file.name) ? "/pastes/" : "/imports/";
          const draft = await api<Draft>("/api/trips/" + tripId + prefix + item.id);
          if (!active(node)) return;
          if (draft.booking) {
            await refresh();
            if (!active(node)) return;
            detail(draft.booking);
          } else addBooking(draft, { travelers: [] });
        }
        batchBack(() => showFile(slot, ensure(dialog.querySelector<HTMLButtonElement>("[data-batch-back]"))));
      }
    );
  }

  async function historyPage(page: number) {
    selected.clear();
    warnings = [];
    const node = screen(
      tr("Mis lotes de importación"),
      <>
        {picker}
        <p>
          {tr(
            "Hasta 50 archivos. PDF, PNG, JPG y EML admiten 4 MiB por archivo. Los ICS y CSV admiten 512 KiB y 200 entradas."
          )}
        </p>
        {batchButton("select", tr("Preparar lote"))}
        <section data-recent=""></section>
      </>,
      async (action, current) => {
        if (action === "select") return choose(current, false);
        if (action === "prev" || action === "next") return historyPage(page + (action === "next" ? 1 : -1));
        const result = await api<Batch>(base + "/" + action);
        if (active(current)) {
          batch = result;
          overview();
        }
      }
    );
    if (initialFiles.length) {
      const incoming = initialFiles;
      initialFiles = [];
      try {
        return await choose(node, false, incoming);
      } catch (error) {
        if (active(node)) showError(error);
      }
    }
    const result = await api<{
      batches: { id: string; firstName: string; ready: number; files: number }[];
      more: boolean;
    }>(base + "?page=" + page);
    if (!active(node)) return;
    renderInto(
      ensure(node.querySelector<HTMLElement>("[data-recent]")),
      result.batches.length || page > 1 ? (
        <>
          <h3>{tr("Mis lotes de las últimas 24 horas")}</h3>
          <ul>
            {result.batches.map((b: { firstName: string; ready: number; files: number; id: string }) => (
              <li key={b.id}>
                {batchButton(b.id, b.firstName)} ·{" "}
                {tr("{ready} de {files} preparados", { ready: b.ready, files: b.files })}
              </li>
            ))}
          </ul>
          {page > 1 ? batchButton("prev", tr("Anterior")) : ""}
          {result.more ? batchButton("next", tr("Siguiente")) : ""}
        </>
      ) : (
        ""
      )
    );
  }

  return historyPage(1);
}
