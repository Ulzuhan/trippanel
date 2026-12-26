import { dialogState } from "./dialog";
import { type Editor } from "./forms";
import { type Wallet, type Draft, type Fields, type Trip } from "./model";
import { dialog, route, workspace, currentTrip } from "./workspace";
import { submitDocument } from "./documents";
import { asBase64, api, asError, feedback, ensure } from "./client";
import { renderWallet } from "./wallet";
import { viewNote, notesDialog, reviewNoteFile, reviewNoteText } from "./notes";
import { importIdeaFile, reviewIdeaChanges, parseCoordinates, reviewPoint } from "./ideas";
import { refresh, loadTrip, render } from "./navigation";
import { saveCost } from "./costs";
import { saveChecklist, reviewChecklist, templatesDialog } from "./checklist";
import { savePush } from "./push";
import { notificationDialog } from "./notifications";
import { changeImap, mailReceiptDialog } from "./mail";
import { addBooking, serializeLeg } from "./booking-form";
import { batchBack, openBatchImports } from "./imports";
import { detail } from "./booking";
import { tr } from "./i18n";
import { connectDialog } from "./assistants";
import { resetPlanner } from "./map";
import { fileImportKind, reviewCapturedBooking } from "./capture";
import { dialogStep, modal, finishReviewForm } from "./dialog";
import { button } from "./ui";
import { additionalLegs } from "./legs";
import { reservationduplicates, reservationsubmit } from "./corrections";
import { reviewSchedule } from "./review";
import { copyLinkField, submitAccess } from "./sharing";
export async function submitForm(formElement: Editor) {
  const fields = new FormData(formElement);
  const data: Fields = {};
  for (const [name, value] of fields) if (typeof value === "string") data[name] = value;
  function attachment(name = "file") {
    const file = fields.get(name);
    if (!(file instanceof File)) throw new Error(tr("Formato no admitido."));
    return file;
  }
  const back = dialogState().returnToFile;
  switch (formElement.dataset.form) {
    case "booking-document":
      return submitDocument(formElement, fields);
    case "wallet-save":
    case "wallet-remove": {
      const path = route("/bookings/" + encodeURIComponent(data.id) + "/wallet");
      const value =
        formElement.dataset.form === "wallet-remove"
          ? null
          : data.kind === "apple"
            ? await asBase64(attachment("pass"))
            : data.url.trim();
      const state = await api<Wallet>(path, { version: Number(data.version), kind: data.kind, value });
      if (formElement.isConnected && dialog.open) renderWallet(data.id, state);
      return;
    }
    case "note-save":
      await api(route("/notes/" + data.id), {
        title: data.title,
        day: data.day,
        body: data.body,
        version: Number(data.version),
        shared: fields.has("shared"),
      });
      return viewNote(data.id);
    case "note-remove":
      await api(route("/notes/" + data.id + "/remove"), { version: Number(data.version) });
      return notesDialog("", workspace.notesDay);
    case "note-import":
      return reviewNoteFile(attachment());
    case "idea-import":
      return importIdeaFile(attachment());
    case "idea-apply": {
      const { patch, version } = formElement.ideaReview;
      try {
        await api(route("/ideas/apply"), { patch, reviewVersion: version, choices: data });
      } catch (cause) {
        const error = asError(cause);
        if (error.status === 409) return reviewIdeaChanges(patch);
        throw error;
      }
      workspace.planDay = "";
      await refresh();
      break;
    }
    case "note-apply": {
      const version = Number(data.version);
      try {
        await api(route("/notes/" + data.id + "/text"), { version, body: data.body });
      } catch (cause) {
        const error = asError(cause);
        if (error.status === 409) return reviewNoteText({ id: data.id, version, body: data.body });
        throw error;
      }
      return viewNote(data.id);
    }
    case "cost":
      return saveCost(data, fields.has("shared"));
    case "checklist":
      await saveChecklist(data);
      break;
    case "checklist-import":
      return reviewChecklist(attachment());
    case "device-push":
      return savePush(fields);
    case "email-subscribe":
    case "email-prefs":
      await api(route("/notifications"), {
        action: formElement.dataset.form === "email-prefs" ? "preferences" : "subscribe",
        address: data.address,
        lead: Number(data.lead),
        kinds: fields.getAll("kinds"),
        changes: fields.has("changes"),
      });
      return notificationDialog();
    case "verify-email":
      await api(route("/notifications"), {
        action: "confirm",
        code: data.code,
      });
      return notificationDialog();
    case "booker":
      await api(route("/bookings/" + encodeURIComponent(data.id) + "/booker"), {
        member: data.member,
        version: Number(data.version),
      });
      if (!formElement.isConnected || !dialog.open) return;
      await refresh();
      if (formElement.isConnected && dialog.open) detail(data.id);
      feedback(tr("Dato privado actualizado."));
      return;
    case "quick-time": {
      const result = await api<{ status: string }>(
        route("/bookings/" + encodeURIComponent(data.id) + "/time"),
        {
          version: Number(data.version),
          confirm: data.confirm === "yes",
          ...(data.date ? { date: data.date, bagDropCloses: data.bagDropCloses } : { time: data.time }),
        },
      );
      if (!formElement.isConnected || !dialog.open) return;
      await refresh();
      feedback(
        result.status === "applied" ? tr("Horario actualizado.") : tr("Propuesta pendiente de aprobación."),
      );
      if (!formElement.isConnected || !dialog.open) return;
      break;
    }
    case "estimate":
      await api(route("/connection-estimate"), {
        arriving: data.arriving,
        departing: data.departing,
        version: Number(data.version),
        minimum: Number(data.minimum),
        maximum: Number(data.maximum),
        source: data.source,
      });
      await refresh();
      break;
    case "place": {
      const [id, slot] = data.key.split("/");
      if (data.decision !== "trip") {
        try {
          await api(route("/bookings/" + id + "/place"), {
            slot,
            version: Number(data.version),
            revision: Number(data.revision),
            ...parseCoordinates(data),
          });
        } catch (error) {
          if (asError(error).status !== 409) throw error;
          const latest = await api<Trip>(route("?drafts=first"));
          if (formElement.isConnected && dialog.open) reviewPoint(latest, data);
          return;
        }
      }
      workspace.selectedStop = data.key;
      workspace.focusStop = "";
      workspace.mapZoom = 1;
      await refresh();
      break;
    }
    case "idea":
      await api(route("/ideas/" + data.id), {
        name: data.name,
        day: data.day,
        note: data.note,
        shared: fields.has("shared"),
        version: Number(data.version),
        ...parseCoordinates(data),
      });
      if (workspace.planDay) workspace.planDay = data.day;
      await refresh();
      break;
    case "imap-connect":
      try {
        return await changeImap({
          action: "connect",
          username: data.username,
          password: data.password,
          folder: data.folder,
          automatic: fields.has("automatic"),
        });
      } finally {
        formElement.elements.password.value = "";
      }
    case "mail-upload": {
      const trip = currentTrip().id;
      const current = () => workspace.trip?.id === trip && formElement.isConnected && dialog.open;
      const file = await asBase64(attachment());
      if (!current()) return;
      const r = await api<{ id: string; repeated?: boolean }>(route("/mail/import"), {
        file,
        alert: data.alert || null,
      });
      if (workspace.trip?.id !== trip) return;
      await refresh();
      if (current()) return mailReceiptDialog(r.id, current, r.repeated);
      return;
    }
    case "mail-draft":
      addBooking(
        await api(route(`/mail/${data.id}/draft?file=${encodeURIComponent(data.fileIndex || "")}`)),
        back ? { travelers: [] } : {},
      );
      if (back) batchBack(back);
      return;
    case "mail-link": {
      const trip = currentTrip().id;
      await api(route("/mail/" + data.id + "/link"), { booking: data.booking });
      if (workspace.trip?.id !== trip) return;
      await refresh();
      if (formElement.isConnected && dialog.open && (await mailReceiptDialog(data.id)) && back)
        batchBack(back);
      return;
    }
    case "mail-rule":
      await api(route("/mail-rule/" + data.id), { sender: data.sender });
      detail(data.id);
      feedback(tr("Regla guardada."));
      return;
    case "credential":
    case "account-credential": {
      if (!fields.has("scopes")) {
        ensure(formElement.querySelector<HTMLElement>("[data-permissions-error]")).textContent = tr(
          "Selecciona al menos un permiso.",
        );
        ensure(formElement.querySelector<HTMLInputElement>('input[name="scopes"]:enabled')).focus();
        return;
      }
      const issued = await api<{ token: string; url: string }>(
        formElement.dataset.form === "credential" ? route("/credentials") : "/api/credentials",
        {
          label: data.label,
          scopes: fields.getAll("scopes"),
        },
      );
      // With Account the credential is created on return, after confirming the access there.
      if (issued.url) location.assign(issued.url);
      else connectDialog(issued.token);
      return;
    }
    case "trip":
      await loadTrip((await api<{ id: string }>("/api/trips", data)).id);
      break;
    case "trip-settings": {
      const saved = await api<{ title: string }>(route("/settings"), data);
      workspace.trips = workspace.trips.map((t) =>
        t.id === currentTrip().id ? { ...t, title: saved.title } : t,
      );
      await refresh();
      break;
    }
    case "trip-delete": {
      const gone = currentTrip().id;
      await api(route("/delete"), data);
      ++workspace.loadGeneration;
      workspace.trips = workspace.trips.filter((t) => t.id !== gone);
      workspace.trip = null;
      resetPlanner();
      history.replaceState(null, "", "/");
      document.title = "TripPanel";
      render();
      feedback(tr("Viaje borrado."));

      break;
    }
    case "duplicate-trip": {
      const result = await api<{ id: string }>(route("/duplicate/" + data.request), {
        ...data,
        sections: fields.getAll("sections"),
      });
      await loadTrip(result.id, "Viaje");
      if (currentTrip().planned.length) workspace.planMode = "planned";
      else if (currentTrip().ideas.length) workspace.planMode = "ideas";
      else if (currentTrip().checklist.length) workspace.planMode = "checklist";
      else if (fields.getAll("sections").includes("notes")) return notesDialog();
      render();
      break;
    }
    case "discard-planned":
      await api(route("/planned/" + data.id + "/discard"), {});
      await refresh();
      break;
    case "save-template":
      await api(route("/checklist-templates/" + data.id), { name: data.name, items: fields.getAll("items") });
      return templatesDialog();
    case "apply-template":
      await api(route("/checklist-templates/" + data.id + "/apply"), {});
      workspace.mine = false;
      workspace.planDay = "";
      await refresh();
      break;
    case "remove-template":
      await api(route("/checklist-templates/" + data.id + "/remove"), {});
      return templatesDialog();
    case "booking-import": {
      const files = fields.getAll("files").filter((file): file is File => file instanceof File);
      const file = files[0];
      const kind = files.length === 1 && fileImportKind(file);
      if (files.length !== 1 || kind === "mail") return openBatchImports(files);
      if (!kind) throw new Error(tr("Formato no admitido."));
      if (kind === "document") {
        const draft = await api<Draft>(route("/imports"), { file: await asBase64(file) });
        return reviewCapturedBooking(formElement, draft);
      }
      if (!file?.size || file.size > 512 * 1024) throw new Error(tr("Elige un archivo de hasta 512 KiB."));
      let text;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      } catch {
        throw new Error(tr("Guarda el archivo con codificación UTF-8."));
      }
      const format = file.name.split(".").at(-1)!.toLowerCase();
      const receipt = await api<{ entries: Fields[] }>(route("/migrations"), { format, text });
      if (!formElement.isConnected || !dialog.open) return;
      workspace.tab = "Cambios";
      await refresh();
      const states: Fields = {
        new: tr("Borrador preparado"),
        pending: tr("Ya pendiente"),
        existing: tr("Ya en el viaje"),
        saved: tr("Ya guardada"),
        changed: tr("La fuente ha cambiado. Se conserva la aportación anterior."),
      };
      if (!formElement.isConnected || !dialog.open) return;
      dialogStep(
        () =>
          modal(
            tr("Resultado de la importación"),
            <ul>
              {receipt.entries.map((row: Fields, rowIndex) => {
                const archived = currentTrip().cancelled?.some((b) => b.id === row.booking);
                const action = row.booking
                  ? button("detail", archived ? tr("Ver historial") : tr("Ver reserva"), "", row.booking)
                  : row.id
                    ? button("review-paste", tr("Revisar"), "", row.id)
                    : "";
                const state =
                  archived || row.state === "cancelled" ? tr("Cancelada en TripPanel") : states[row.state];
                return (
                  <li key={rowIndex}>
                    <strong>{row.label}</strong>
                    <p>{row.error || state}</p>
                    {action}
                  </li>
                );
              })}
            </ul>,
          ),
        tr("Volver a la importación"),
        ensure(formElement.querySelector<HTMLButtonElement>("button.primary")),
      );
      return;
    }
    case "paste":
      return reviewCapturedBooking(formElement, await api<Draft>(route("/pastes"), data));
    case "ticket-times": {
      const submitted = JSON.stringify(data);
      const result = await api<Fields>(route("/ticket-times"), data);
      if (
        formElement.isConnected &&
        dialog.open &&
        submitted === JSON.stringify(Object.fromEntries(new FormData(formElement)))
      ) {
        formElement.applyTicketTimes(result);
      }
      return;
    }
    case "booking": {
      const firstLeg = { fields: data, travelers: fields.getAll("travelers").map(String) };
      const legs = additionalLegs(formElement);
      if (!data.planned && !data.mail && !data.paste && !data.draft) {
        formElement.dataset.bookingRequest ||= Array.from(
          crypto.getRandomValues(new Uint8Array(16)),
          (value) => value.toString(16).padStart(2, "0"),
        ).join("");
        data.requestId = formElement.dataset.bookingRequest;
      }
      const file = fields.get("file");
      if (file instanceof File && file.size) data.pdf = await asBase64(file);
      if (formElement.confirmDistinct) data.confirmDistinct = formElement.confirmDistinct;
      try {
        const path = data.planned
          ? "/planned/" + data.planned + "/confirm"
          : data.mail
            ? "/mail/" + data.mail + "/confirm"
            : data.paste
              ? "/pastes/" + data.paste + "/confirm"
              : data.draft
                ? "/imports/" + data.draft + "/confirm"
                : "/bookings";
        await api(route(path), {
          ...serializeLeg(firstLeg),
          additionalLegs: legs.length ? legs.map(serializeLeg) : undefined,
        });
      } catch (cause) {
        const error = asError(cause);
        if (error.status === 409 && error.review)
          return reservationduplicates(formElement, error, [firstLeg, ...legs]);
        throw error;
      }
      finishReviewForm(formElement);
      if (!formElement.isConnected || !dialog.open) return;
      if (!back) {
        workspace.tab = "Viaje";
        if (data.planned) {
          workspace.planMode = "bookings";
          workspace.planDay = data.date;
        }
        workspace.mine = false;
      }
      try {
        await refresh();
      } catch {
        if (formElement.isConnected && dialog.open) dialog.close();
        feedback(tr("Reserva guardada. La agenda se actualizará cuando recupere la conexión."));
        return;
      }
      if (!formElement.isConnected || !dialog.open) return;
      feedback(tr("Reserva guardada"));
      if (back) return back();
      break;
    }
    case "schedule-import": {
      const file = attachment();
      if (!file?.size || file.size > 12 * 1024)
        throw new Error(tr("Selecciona un archivo de horario de hasta 12 KiB."));
      let patch;
      try {
        patch = JSON.parse(await file.text());
      } catch {
        throw new Error(tr("El archivo de horario debe ser JSON."));
      }
      if (
        !workspace.trip ||
        patch?.format !== "trippanel-schedule-v1" ||
        patch.trip !== currentTrip().id ||
        patch.member !== currentTrip().me
      ) {
        throw new Error(tr("Selecciona un horario de este viaje y perfil."));
      }
      return reviewSchedule(patch);
    }
    case "schedule-submit": {
      const { patch, version } = formElement.scheduleReview;
      let result;
      try {
        result = await api<{ status: string }>(route("/proposals/submit"), {
          patch,
          reviewVersion: version,
          choices: data,
        });
      } catch (cause) {
        const error = asError(cause);
        if (error.status === 409) return reviewSchedule(patch);
        throw error;
      }
      await refresh();
      feedback(
        result.status === "pending"
          ? tr("Propuesta pendiente de aprobación.")
          : result.status === "applied"
            ? tr("Esta propuesta ya está aprobada.")
            : tr("Se conserva el horario del viaje."),
      );
      break;
    }
    case "booking-change":
      return reservationsubmit(formElement, data);
    case "confirm-cancellation":
      await api(route(`/changes/${data.id}/approve`), { confirmBooking: data.booking });
      if (!formElement.isConnected || !dialog.open) return;
      try {
        await refresh();
        feedback(tr("Cancelada en TripPanel"));
      } catch {
        feedback(tr("Cancelación confirmada. Actualiza la agenda cuando recuperes la conexión."));
      }
      break;
    case "trip-access":
      return submitAccess(formElement, data);
    case "invite": {
      const member = data.member ? currentTrip().members.find((m) => m.id === data.member) : null;
      const { token } = await api<{ token: string }>(route("/invite"), {
        ...data,
        version: member?.accessVersion,
      });
      if (!formElement.isConnected || !dialog.open) return;
      await refresh();
      if (!formElement.isConnected || !dialog.open) return;
      modal(
        tr("Invitación de un solo uso"),
        <>
          <p>{tr("Entrega este enlace a la persona invitada. Podrá canjearlo en su propio navegador.")}</p>
          {copyLinkField(
            tr("Invitación"),
            tr("Copiar invitación"),
            "invite",
            location.origin + "/#invite=" + token,
          )}
          <p className="metadata" role="status" data-copy-status=""></p>
          {button("share", tr("Volver a compartir"), "text-btn")}
        </>,
      );
      return;
    }
  }
  dialog.close();
}
