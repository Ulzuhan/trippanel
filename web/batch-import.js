"use strict";

function batchButton(key, label) {
  return `<button type="button" data-batch="${esc(key)}">${esc(label)}</button>`;
}

function batchBack(callback) {
  const back = document.createElement("button");
  back.type = "button";
  back.dataset.batchBack = "";
  back.textContent = tr("Volver al archivo");
  back.returnToFile = callback;
  back.onclick = () => callback().catch(showError);
  dialog.querySelector("#dialog-body").append(back);
}

async function pendingPage(page) {
  const { entries, more } = await api(route("/pending-imports?page=" + page));
  modal(tr("Importaciones por revisar"), pendingRows(entries) +
    `<div class="actions">${page > 1 ? button("pending-page", tr("Anterior"), "", String(page - 1)) : ""}
    ${more ? button("pending-page", tr("Siguiente"), "", String(page + 1)) : ""}</div>`);
}

function openBatchImports(initialFiles = []) {
  const member = trip.me, tripId = trip.id, base = route("/import-batches");
  let root, batch, selected = new Map(), warnings = [];
  const active = node => node?.isConnected && dialog.open && trip?.id === tripId && trip.me === member;
  const key = f => JSON.stringify([f.name, f.size, f.sha]);
  const eligible = f => f.state === "waiting" || Boolean(f.retryable);
  const picker = '<label>' + tr("Archivos del viaje") +
    '<input type="file" multiple accept=".pdf,.png,.jpg,.jpeg,.eml,.ics,.csv"></label>';
  const notice = () => warnings.length
    ? "<ul>" + warnings.map(w => "<li>" + esc(w) + "</li>").join("") + "</ul>" : "";

  function screen(title, content, click) {
    modal(title, '<section data-batch-screen>' + content + '</section>');
    root = dialog.querySelector("[data-batch-screen]");
    const node = root;
    node.onclick = async event => {
      const target = event.target.closest("button[data-batch]");
      if (!target || target.disabled) return;
      target.disabled = true;
      try { await click(target.dataset.batch, node); }
      catch (error) { if (active(node)) showError(error); }
      finally { target.disabled = false; }
    };
    return node;
  }

  async function choose(node, resume, picked = null) {
    const input = node.querySelector("input[type=file]");
    const incoming = picked ?? Array.from(input.files);
    if (!incoming.length || incoming.length > 50) throw new Error(tr("Selecciona entre uno y 50 archivos."));
    if (!crypto.subtle) throw new Error(tr("Para comprobar los archivos, abre TripPanel mediante HTTPS o en localhost."));
    warnings = [];
    const found = new Map(), files = [];
    input.disabled = true;
    try {
      for (const file of incoming) {
        if (!active(node)) return;
        const ext = file.name.split(".").pop().toLowerCase();
        const limit = ["csv", "ics"].includes(ext) ? 512 * 1024 : 4 * 1024 * 1024;
        if (!/\.(pdf|png|jpe?g|eml|ics|csv)$/i.test(file.name) || /[\\/\x00-\x1f\x7f]/.test(file.name) ||
            Array.from(file.name).length > 255 || !file.size || file.size > limit) {
          warnings.push(tr("{name} · Formato, nombre o tamaño no admitido.", { name: file.name }));
          continue;
        }
        const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
        const desc = { name: file.name, size: file.size, sha: Array.from(hash, b => b.toString(16).padStart(2, "0")).join("") };
        if (resume && !batch.files.some(f => key(f) === key(desc))) {
          warnings.push(tr("{name} · El archivo no coincide con el recibo.", { name: file.name }));
          continue;
        }
        if (!found.has(key(desc))) files.push(desc);
        found.set(key(desc), file);
      }
    } finally { input.disabled = false; }
    if (!active(node)) return;
    if (!files.length) throw new Error(warnings.join("\n"));
    if (!resume) {
      const result = await api(base, { files });
      if (!active(node)) return;
      batch = result;
    }
    for (const f of batch.files.filter(eligible)) {
      if (found.has(key(f))) selected.set(key(f), found.get(key(f)));
    }
    await send();
  }

  function fileRows() {
    return batch.files.map(f => {
      const status = f.state === "ready" ? trn(f.entries, "1 entrada", "{n} entradas") + " · " +
        trn(f.issues, "1 incidencia", "{n} incidencias") :
        f.error || tr("Pendiente de envío");
      return `<li><strong>${esc(f.name)}</strong><p>${esc(status)}</p>
        ${f.state === "ready" ? batchButton("file-" + f.slot, tr("Ver entradas")) : ""}</li>`;
    }).join("");
  }

  function overview() {
    const missing = batch.files.filter(eligible);
    const canSend = missing.some(f => selected.has(key(f)));
    screen(tr("Recibo del lote"), notice() + "<ul>" + fileRows() + "</ul>" +
      (canSend ? batchButton("send", tr("Continuar envío")) : "") +
      (missing.length ? "<p>" + tr("Para retomar el lote, selecciona de nuevo los archivos pendientes con su nombre y contenido originales.") + "</p>" +
        picker + batchButton("resume", tr("Retomar con estos archivos")) : "") +
      batchButton("recent", tr("Ver mis lotes")), async (action, node) => {
        if (action === "send") return send();
        if (action === "resume") return choose(node, true);
        if (action === "recent") return historyPage(1);
        return showFile(Number(action.slice(5)), node);
      });
  }

  async function send() {
    let paused = false;
    const node = screen(tr("Preparando archivos"), '<p role="status"></p>' + batchButton("pause", tr("Pausar tras este archivo")),
      async () => { paused = true; });
    try {
      for (const f of batch.files) {
        if (!active(node) || paused) break;
        const file = selected.get(key(f));
        if (!eligible(f) || !file) continue;
        node.querySelector('[role="status"]').textContent =
          tr("{name} · {n} de {total}", { name: f.name, n: f.slot + 1, total: batch.files.length });
        const encoded = await asBase64(file);
        if (!active(node)) break;
        const result = await api(base + "/" + batch.id + "/" + f.slot, { file: encoded });
        Object.assign(f, result);
        if (!eligible(f)) selected.delete(key(f));
      }
    } catch (error) {
      if (active(node)) warnings.push(error.message);
    } finally {
      if (trip?.id === tripId && trip.me === member) await refresh();
      if (active(node)) overview();
    }
  }

  async function showFile(slot, previous) {
    const file = await api(base + "/" + batch.id + "/" + slot);
    if (!active(previous)) return;
    const states = { pending: tr("Por revisar"), saved: tr("Reserva guardada"), existing: tr("Ya en el viaje"),
      changed: tr("La fuente cambió. Se conserva la aportación anterior."), unavailable: tr("Borrador descartado o caducado."),
      mail: tr("Correo importado") };
    screen(file.name, '<ul>' + file.items.map((item, i) => `<li><strong>${esc(item.label)}</strong>
      <p>${esc(item.error || states[item.state])}</p>${!item.error && item.state !== "unavailable" &&
        (item.id || item.booking) ? batchButton(String(i), item.booking ? tr("Ver reserva") :
          item.state === "mail" ? tr("Ver correo") : tr("Revisar")) : ""}</li>`).join("") + "</ul>" +
      batchButton("back", tr("Volver al lote")), async (action, node) => {
        if (action === "back") return overview();
        const item = file.items[Number(action)];
        if (item.state === "mail") {
          if (!await mailReceiptDialog(item.id, () => active(node))) return;
        } else if (item.booking) {
          await refresh();
          if (!active(node)) return;
          detail(item.booking);
        } else {
          const prefix = /\.(csv|ics)$/i.test(file.name) ? "/pastes/" : "/imports/";
          const draft = await api("/api/trips/" + tripId + prefix + item.id);
          if (!active(node)) return;
          if (draft.booking) { await refresh(); if (!active(node)) return; detail(draft.booking); }
          else addBooking(draft, { travelers: [] });
        }
        batchBack(() => showFile(slot, dialog.querySelector("[data-batch-back]")));
      });
  }

  async function historyPage(page) {
    selected.clear();
    warnings = [];
    const node = screen(tr("Mis lotes de importación"), picker +
      "<p>" + tr("Hasta 50 archivos. PDF, PNG, JPG y EML admiten 4 MiB por archivo. Los ICS y CSV admiten 512 KiB y 200 entradas.") + "</p>" +
      batchButton("select", tr("Preparar lote")) + '<section data-recent></section>', async (action, current) => {
        if (action === "select") return choose(current, false);
        if (action === "prev" || action === "next") return historyPage(page + (action === "next" ? 1 : -1));
        const result = await api(base + "/" + action);
        if (active(current)) { batch = result; overview(); }
      });
    if (initialFiles.length) {
      const incoming = initialFiles;
      initialFiles = [];
      try { return await choose(node, false, incoming); }
      catch (error) { if (active(node)) showError(error); }
    }
    const result = await api(base + "?page=" + page);
    if (!active(node)) return;
    node.querySelector("[data-recent]").innerHTML = result.batches.length || page > 1
      ? "<h3>" + tr("Mis lotes de las últimas 24 horas") + "</h3><ul>" + result.batches.map(b =>
        `<li>${batchButton(b.id, b.firstName)} · ${tr("{ready} de {files} preparados", { ready: b.ready, files: b.files })}</li>`).join("") + "</ul>" +
        (page > 1 ? batchButton("prev", tr("Anterior")) : "") + (result.more ? batchButton("next", tr("Siguiente")) : "") : "";
  }

  return historyPage(1);
}
