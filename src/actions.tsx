import { dialogState } from "./dialog";
import { dialog, route, workspace, accountChannel, currentTrip, app } from "./workspace";
import { type Editor } from "./forms";
import { documentDialog } from "./documents";
import { api, ensure, feedback, showError } from "./client";
import { type Wallet, type Boarding, type Tab, type Mode, type Draft, type Preferences } from "./model";
import { renderWallet, boardingDetails, walletFields } from "./wallet";
import { modal, dialogStep, finishReviewForm } from "./dialog";
import { tr } from "./i18n";
import { button, form, control } from "./ui";
import { enterAccount, leaveAccount } from "./account";
import { loadTrip, tripUrl, render, renderKeepingFocus, refresh, refreshDecision } from "./navigation";
import { newTrip, tripSettings } from "./trip-settings";
import { addBooking, ticketTimesDialog } from "./booking-form";
import { titleOf } from "./format";
import {
  templatesDialog,
  saveTemplateDialog,
  templateDialog,
  checklistDialog,
  importChecklistDialog,
  applyChecklist,
} from "./checklist";
import * as TripStreets from "./street-map";
import { resetMap, dayRouteDialog, centerMapStop, fitMapStops, drawMap } from "./map";
import { estimateDialog, previewDriving } from "./connections";
import { placeDialog, ideaDialog } from "./ideas";
import { notesDialog, viewNote, noteEditor, confirmNoteRemoval } from "./notes";
import { costList, costEditor } from "./costs";
import { detail, reservationLink } from "./booking";
import { directoryDetail, bookingDirectory } from "./directory";
import { openFlightHistory } from "./flights";
import { mailDialog, changeImap, mailRuleDialog, mailReceiptDialog } from "./mail";
import { batchBack, openBatchImports, pendingPage } from "./imports";
import { bookingImport } from "./capture";
import { replaceView } from "./dom";
import { reservationedit, reservationconfirm } from "./corrections";
import { pushDialog, deviceSettings, disablePush } from "./push";
import { changeAlerts } from "./ChangeAlerts";
import { notificationDialog } from "./notifications";
import { assistantsCenter, updateConnections, type Center } from "./assistants";
import { shareDialog, copyDialogLink, inviteDialog, accessDialog, confirmAccess } from "./sharing";
import { bindProfile, readLocker, supported } from "./device/vault";
import { offlineDialog } from "./downloads";
import { connectionDialog, quickTimeDialog } from "./ConnectionPanel";
import { ticketDialog, bookerDialog } from "./Tickets";
import { decisionDialog } from "./Proposals";
export async function runAction(action: string, id = "", trigger: HTMLButtonElement) {
  const back = dialog.open && dialogState().returnToFile;
  switch (action) {
    case "ticket":
      return dialogStep(() => ticketDialog(id), tr("Volver a la reserva"), trigger);
    case "booker":
      return dialogStep(() => bookerDialog(id), tr("Volver a la reserva"), trigger);
    case "ticket-detail":
      return dialogStep(() => detail(id), tr("Volver al billete"), trigger);
    case "link-detail":
      return dialogStep(() => detail(id), tr("Volver a la conexión"), trigger);
    case "quick-time":
      return dialogStep(() => quickTimeDialog(id), tr("Volver"), trigger);
    case "connection":
      return dialogStep(() => connectionDialog(id), tr("Volver"), trigger);
    case "review-schedule": {
      if (dialog.open) dialog.close();
      workspace.dialogOrigin = null;
      if (workspace.tab !== "Cambios") history.pushState(null, "", tripUrl(currentTrip().id, "Cambios"));
      workspace.tab = "Cambios";
      render();
      const card = document.getElementById("proposal-" + id);
      const active = document.querySelector<HTMLButtonElement>('.tabs [aria-current="page"]');
      active?.focus({ preventScroll: true });
      if (card && card.getBoundingClientRect().top + window.scrollY > window.innerHeight / 2)
        card.scrollIntoView({ block: "start" });
      else window.scrollTo(0, 0);
      break;
    }
    case "document-access":
    case "booking-document":
      return documentDialog(id, trigger, action === "document-access");
    case "wallet": {
      const previous = dialog.querySelector<HTMLElement>("header");
      const state = await api<Wallet>(route("/bookings/" + encodeURIComponent(id) + "/wallet"));
      if (previous?.isConnected && dialog.open) renderWallet(id, state);
      break;
    }
    case "wallet-boarding": {
      const previous = dialog.querySelector<HTMLElement>("header");
      const data = await api<Boarding>(route("/bookings/" + encodeURIComponent(id) + "/wallet/boarding"));
      if (previous?.isConnected && dialog.open)
        modal(
          tr("Datos de mi pase"),
          <>
            {boardingDetails(data)}
            {button("wallet", tr("Volver a mi cartera"), "", id)}
          </>,
        );
      break;
    }
    case "wallet-google": {
      const previous = dialog.querySelector<HTMLElement>("header");
      const { url } = await api<{ url: string }>(
        route("/bookings/" + encodeURIComponent(id) + "/wallet/google"),
      );
      if (previous?.isConnected && dialog.open) location.assign(url);
      break;
    }
    case "wallet-remove-apple":
    case "wallet-remove-google": {
      const kind = action.endsWith("apple") ? "apple" : "google";
      const version = Number(ensure(dialog.querySelector<HTMLInputElement>('[name="version"]')).value);
      modal(
        tr("Quitar pase"),
        <>
          {form(
            "wallet-remove",
            <>
              {walletFields(id, version, kind)}
              <p>
                {kind === "apple"
                  ? tr("Se quitará de tu cartera de TripPanel el archivo .pkpass de esta reserva.")
                  : tr("Se quitará de tu cartera de TripPanel el enlace de Google de esta reserva.")}
              </p>
            </>,
            tr("Confirmar retirada"),
          )}
          {button("wallet", tr("Volver a mi cartera"), "", id)}
        </>,
      );
      break;
    }
    case "close":
      dialog.close();
      break;
    case "login":
      await enterAccount();
      break;
    case "logout":
    case "logout-discard": {
      const scope = workspace.deviceProfile;
      if (action === "logout" && scope && supported()) {
        const locker = await readLocker().catch(() => undefined);
        if (workspace.deviceProfile !== scope) return;
        if (locker?.profile?.scope === scope && locker.records.some((r) => r.drafts)) {
          return modal(
            tr("Hay cambios sin enviar."),
            <>
              <p>
                {tr(
                  "Si cierras sesión, se eliminarán las copias y los borradores de este navegador. Puedes volver para revisar los cambios antes de salir.",
                )}
              </p>
              <div className="actions">
                {button("close", tr("Volver"))}
                {button("logout-discard", tr("Cerrar sesión y borrar copias"), "danger")}
              </div>
            </>,
          );
        }
      }
      await api("/api/auth/logout", {});
      if (scope) await bindProfile("", scope, true).catch(() => {});
      if (workspace.deviceProfile !== scope) return;
      if (workspace.viewSession) accountChannel?.postMessage({ logout: workspace.viewSession });
      leaveAccount();
      break;
    }
    case "demo":
      if (workspace.accountMode && !workspace.signedIn) {
        location.assign("/demo");
        break;
      }
      await loadTrip((await api<{ id: string }>("/api/demo", {})).id);
      break;
    case "new-trip":
      if (workspace.accountMode && !workspace.signedIn) {
        await enterAccount(true);
        break;
      }
      newTrip();
      break;
    case "duplicate-trip":
      return dialogStep(
        () =>
          modal(
            tr("Duplicar viaje"),
            form(
              "duplicate-trip",
              <>
                <input type="hidden" name="request" defaultValue={crypto.randomUUID()} />
                {control(
                  "title",
                  tr("Nombre del nuevo viaje"),
                  "text",
                  currentTrip().title.slice(0, 149) + " · " + tr("copia"),
                  true,
                )}
                {control("date", tr("Fecha de inicio"), "date", currentTrip().date, true)}
                <fieldset className="full">
                  <legend>{tr("Qué quieres llevar al nuevo viaje")}</legend>
                  <label className="check">
                    <input type="checkbox" name="sections" value="itinerary" defaultChecked={true} />
                    {tr("Itinerario por confirmar")}
                  </label>
                  <label className="check">
                    <input type="checkbox" name="sections" value="ideas" defaultChecked={true} />
                    {tr("Ideas visibles")}
                  </label>
                  <label className="check">
                    <input type="checkbox" name="sections" value="checklist" defaultChecked={true} />
                    {tr("Tareas y equipaje visibles")}
                  </label>
                  <label className="check">
                    <input type="checkbox" name="sections" value="notes" />
                    {tr("Notas visibles")}
                  </label>
                </fieldset>
                <p className="full">
                  {tr(
                    "Las fechas se ajustan al nuevo inicio. Empezarás como único viajero. Los billetes, localizadores y costes pertenecen al viaje original.",
                  )}
                </p>
              </>,
              tr("Crear copia"),
            ),
          ),
        tr("Volver a los datos del viaje"),
        trigger,
      );
    case "confirm-planned":
      addBooking(null, ensure(currentTrip().planned.find((p) => p.id === id)), id);
      break;
    case "discard-planned":
      modal(
        tr("Quitar del plan"),
        form(
          "discard-planned",
          <>
            <input type="hidden" name="id" defaultValue={id} />
            <p>{titleOf(ensure(currentTrip().planned.find((p) => p.id === id)))}</p>
          </>,
          tr("Quitar tramo previsto"),
        ),
      );
      break;
    case "templates":
      return templatesDialog();
    case "save-template":
      return saveTemplateDialog();
    case "view-template":
      return templateDialog(id);
    case "remove-template":
      modal(
        tr("Eliminar plantilla"),
        form(
          "remove-template",
          <>
            <input type="hidden" name="id" defaultValue={id} />
            <p>{tr("Las tareas que ya añadiste a un viaje seguirán allí.")}</p>
          </>,
          tr("Eliminar plantilla"),
        ),
      );
      break;
    case "airport":
      if (workspace.airportMode && history.state?.fromToday) return history.back();
      workspace.airportMode = !workspace.airportMode;
      if (workspace.airportMode) history.pushState({ fromToday: true }, "", tripUrl(currentTrip().id, "Hoy"));
      render();
      app.querySelector<HTMLButtonElement>('[data-action="airport"]')?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
      break;
    case "trip-day":
      workspace.planDay = id;
      workspace.planMode = "bookings";
      workspace.mine = true;
      resetMap();
      return runAction("tab", "Viaje", trigger);
    case "tab":
      if (workspace.tab !== id) history.pushState(null, "", tripUrl(currentTrip().id, id));
      workspace.tab = id as Tab;
      renderKeepingFocus(trigger);
      window.scrollTo(0, 0);
      break;
    case "jump-group": {
      const heading = app.querySelector<HTMLElement>(".travel-party h2");
      if (!heading) break;
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
      heading.scrollIntoView({ block: "center" });
      break;
    }
    case "plan-mode":
      workspace.planMode = id as Mode;
      if (id === "checklist" || id === "planned") {
        workspace.streetMode = false;
        TripStreets.close();
      }
      resetMap();
      renderKeepingFocus(trigger);
      break;
    case "day-route":
      return dayRouteDialog();
    case "toggle-map":
      workspace.mapOpen = !workspace.mapOpen;
      render();
      if (workspace.mapOpen) {
        app.querySelector<HTMLElement>(".map-panel h2")?.focus({ preventScroll: true });
        app.querySelector<HTMLElement>(".map-panel")?.scrollIntoView({ block: "start" });
      } else app.querySelector<HTMLButtonElement>('[data-action="toggle-map"]')?.focus();
      break;
    case "street-toggle":
      workspace.streetMode = navigator.onLine && !workspace.streetMode;
      render();
      break;
    case "focus-stop":
      return centerMapStop(id);
    case "fit-map":
      return fitMapStops();
    case "zoom-map":
      workspace.mapZoom = Math.min(64, Math.max(0.25, workspace.mapZoom * (id === "in" ? 2 : 0.5)));
      await drawMap();
      break;
    case "estimate":
      return dialogStep(() => estimateDialog(id), tr("Volver"), trigger);
    case "driving-preview":
      await previewDriving();
      break;
    case "use-driving": {
      const { elements } = ensure(dialog.querySelector<Editor>('form[data-form="estimate"]'));
      elements.minimum.value = elements.maximum.value = id;
      elements.source.value = "osrm";
      elements.maximum.focus();
      break;
    }
    case "clear-estimate": {
      const form = ensure(dialog.querySelector<Editor>('form[data-form="estimate"]'));
      const fields = Object.fromEntries(new FormData(form));
      await api(route("/connection-estimate"), {
        arriving: fields.arriving,
        departing: fields.departing,
        version: Number(fields.version),
        clear: true,
      });
      await refresh();
      dialog.close();
      break;
    }
    case "edit-place":
      placeDialog(id);
      break;
    case "new-check":
      checklistDialog(id);
      break;
    case "notes-page":
      return notesDialog(id, workspace.notesDay);
    case "notes-day":
      return notesDialog("", id);
    case "all-notes":
      return notesDialog();
    case "view-note":
      return viewNote(id);
    case "new-note":
      return noteEditor();
    case "edit-note":
      return viewNote(id, true);
    case "remove-note":
      return confirmNoteRemoval(id);
    case "import-note":
      return modal(
        tr("Importar nota editada"),
        form(
          "note-import",
          <label className="full">
            {tr("Archivo de la nota editada sin conexión")}
            <input type="file" name="file" accept=".json,application/json" required />
          </label>,
          tr("Revisar texto"),
        ),
      );
    case "import-idea":
      return modal(
        tr("Importar idea editada"),
        form(
          "idea-import",
          <label className="full">
            {tr("Archivo de la idea sin conexión")}
            <input type="file" name="file" accept=".json,application/json" required />
          </label>,
          tr("Revisar idea"),
        ),
      );
    case "costs":
      if (navigator.onLine || !workspace.trip?.tabUpOrigin) await refresh();
      return costList(id);
    case "new-cost":
      return costEditor(null, id === "shared");
    case "edit-cost": {
      const item = ensure(currentTrip().costs.entries.find((entry) => entry.id === id));
      return costEditor(item, item.shared);
    }
    case "remove-cost": {
      const item = ensure(currentTrip().costs.entries.find((entry) => entry.id === id));
      const version = Number(ensure(dialog.querySelector<HTMLInputElement>('[name="version"]')).value);
      await api(route("/costs/" + id + "/remove"), { version });
      await refresh();
      return costList(item.shared ? "shared" : "personal");
    }
    case "edit-check": {
      const item = ensure(currentTrip().checklist.find((i) => i.id === id));
      checklistDialog(item.kind, item);
      break;
    }
    case "remove-check": {
      const version = Number(ensure(dialog.querySelector<HTMLInputElement>('[name="version"]')).value);
      await api(route("/checklist/" + id + "/remove"), { version });
      await refresh();
      dialog.close();
      break;
    }
    case "import-check":
      return importChecklistDialog();
    case "apply-checks":
      return applyChecklist();
    case "idea-map":
      ideaDialog("", undefined, true);
      break;
    case "edit-idea":
      ideaDialog(id);
      break;
    case "remove-idea": {
      const idea = currentTrip().ideas.find((i) => i.id === id);
      await api(route("/ideas/" + id + "/remove"), { version: ensure(idea).version });
      await refresh();
      dialog.close();
      break;
    }
    case "filter":
      resetMap();
      workspace.mine = id === "mine";
      renderKeepingFocus(trigger);
      break;
    case "duplicate-detail":
      return dialogStep(() => detail(id), tr("Volver a la comparación"), trigger);
    case "milestone":
    case "detail":
      detail(id);
      break;
    case "directory-leg":
      directoryDetail(id, ensure(dialogState().directory));
      break;
    case "all-days":
      workspace.planDay = "";
      resetMap();
      renderKeepingFocus(trigger);
      break;
    case "flight-history":
      return openFlightHistory();
    case "directory":
      bookingDirectory();
      break;
    case "directory-detail":
      directoryDetail(id);
      break;
    case "mail":
      return mailDialog();
    case "imap":
      return changeImap();
    case "imap-start":
    case "imap-stop":
      return changeImap({ action: "automatic", id, enabled: action === "imap-start" });
    case "imap-sync":
      return changeImap({ action: "sync", id });
    case "imap-disconnect":
      modal(
        tr("Desconectar carpeta"),
        <>
          <p>
            {tr(
              "Se eliminará la contraseña guardada. Los correos ya importados seguirán en tu bandeja de TripPanel.",
            )}
          </p>
          {button("imap-confirm-disconnect", tr("Confirmar desconexión"), "", id)}
          {button("imap", tr("Volver a la carpeta"))}
        </>,
      );
      return;
    case "imap-confirm-disconnect":
      return changeImap({ action: "disconnect", id });
    case "mail-rule":
      return mailRuleDialog(id);
    case "mail-receipt":
      if ((await mailReceiptDialog(id)) && back && dialog.open) batchBack(back);
      break;
    case "mail-enable":
    case "mail-revoke":
      await api(route("/mail/address"), { enabled: action === "mail-enable" });
      return mailDialog();
    case "mail-discard": {
      const trip = currentTrip().id;
      await api(route("/mail/" + id + "/discard"), {});
      if (workspace.trip?.id !== trip) return;
      await refresh();
      if (trigger.isConnected && dialog.open) return back ? back() : mailDialog();
      return;
    }
    case "bulk-import":
      return openBatchImports();
    case "booking-import":
      return dialogStep(bookingImport, tr("Volver al alta manual"), trigger);
    case "pending-page":
      return pendingPage(Number(id));
    case "paste":
      return dialogStep(
        () =>
          modal(
            tr("Pegar texto o enlace"),
            form(
              "paste",
              <>
                <label className="full">
                  {tr("Texto de la reserva")}
                  <textarea name="text" maxLength={24000} rows={6}></textarea>
                </label>
                {control("url", tr("Enlace de la reserva"), "url", "", false, { maxLength: 2048 })}
                <p className="muted full">
                  {tr(
                    "Pega una confirmación, un enlace o ambos. Si solo tienes el enlace, podrás completar los horarios al revisar.",
                  )}
                </p>
              </>,
              tr("Preparar borrador"),
            ),
          ),
        trigger.closest(".entry-methods") ? tr("Volver al alta manual") : tr("Volver a la importación"),
        trigger,
      );
    case "pasted-source": {
      const trigger = dialog.querySelector<HTMLButtonElement>('[data-action="pasted-source"]');
      const source = await api<{ text: string; url: string }>(route("/bookings/" + id + "/source"));
      if (trigger?.isConnected && dialog.open)
        replaceView(
          trigger,
          <section className="evidence">
            <h3>{tr("Aportación original")}</h3>
            {source.text ? <pre>{source.text}</pre> : ""}
            {reservationLink(source.url, tr("Consultar enlace original"))}
          </section>,
        );
      break;
    }
    case "review-paste":
    case "review-import":
      {
        const source = trigger.closest<HTMLElement>("#dialog-body");
        const draft = await api<Draft>(route((action === "review-paste" ? "/pastes/" : "/imports/") + id));
        const open = () => (draft.booking ? detail(draft.booking) : addBooking(draft));
        if (source && trigger.isConnected) dialogStep(open, tr("Volver a la revisión de archivos"), trigger);
        else if (!source && trigger.isConnected) open();
      }
      break;
    case "discard-paste":
    case "discard-import":
      await api(route((action === "discard-paste" ? "/pastes/" : "/imports/") + id + "/discard"), {});
      finishReviewForm(trigger.form);
      await refresh();
      if (back) return back();
      dialog.close();
      break;
    case "fill-gap": {
      const g = currentTrip().gaps[Number(id)];
      if (!g) return;
      const fields =
        g.kind === "lodging"
          ? { kind: "stay", date: g.start, checkOutDate: g.end }
          : { kind: "transfer", date: g.end, from: g.from, to: g.to };
      addBooking(null, {
        ...fields,
        travelers: workspace.mine ? [currentTrip().me] : g.travelers,
      });
      break;
    }
    case "add":
      addBooking();
      break;
    case "ticket-times":
      ticketTimesDialog(trigger);
      break;
    case "propose":
      return reservationedit(id, trigger);
    case "cancel-booking":
      return reservationedit(id, trigger, true);
    case "review-cancellation":
      return reservationconfirm(id);
    case "resolve-conflict":
      await api(route(`/changes/${id}/decline`), {});
      await refreshDecision(id);
      feedback(tr("Discrepancia cerrada. Se conserva la reserva."));
      break;
    case "consider-undo":
    case "consider-reopen":
    case "consider-approve":
    case "consider-decline":
      return decisionDialog(id, action.slice("consider-".length));
    case "undo":
    case "reopen": {
      const change = ensure(currentTrip().changes.find((c) => c.id === id && c.revisit === action));
      const booking = ensure(currentTrip().bookings.find((b) => b.id === change.booking));
      const result = await api<{ id: string }>(route("/changes/" + encodeURIComponent(id) + "/" + action), {
        version: booking.revision,
      });
      if (dialog.open && trigger.isConnected) dialog.close();
      await refreshDecision(result.id);
      feedback(tr("Propuesta reabierta"));
      break;
    }
    case "decline":
      await api(route(`/changes/${id}/decline`), {});
      if (dialog.open && trigger.isConnected) dialog.close();
      await refreshDecision(id);
      feedback(tr("Propuesta rechazada. Se conserva la reserva."));
      break;
    case "import-schedule":
      return modal(
        tr("Importar horario"),
        form(
          "schedule-import",
          <label>
            {tr("Archivo del horario sin conexión")}
            <input name="file" type="file" accept=".json,application/json" required />
          </label>,
          tr("Comparar horarios"),
        ),
      );
    case "approve": {
      const result = await api<{ status: string }>(route(`/changes/${id}/approve`), {});
      if (dialog.open && trigger.isConnected) dialog.close();
      await refreshDecision(id);
      feedback(
        result.status === "review"
          ? tr("Revisa el aviso actualizado en Cambios. La reserva conserva su horario.")
          : tr("Cambio confirmado."),
      );
      break;
    }
    case "replay":
      await api(route(`/replay/${id}`), {});
      await refresh();
      break;
    case "device-push":
      return pushDialog();
    case "renew-push-key":
      await deviceSettings.subscription?.unsubscribe();
      return pushDialog();
    case "disable-push":
      return disablePush();
    case "change-alerts":
      return changeAlerts();
    case "emails":
      return notificationDialog();
    case "disable-emails":
      await api(route("/notifications"), { action: "disable" });
      dialog.close();
      feedback(tr("Avisos desactivados."));
      break;
    case "resend-email": {
      const p = await api<Preferences>(route("/notifications"));
      await api(route("/notifications"), {
        action: "subscribe",
        address: p.address,
        lead: p.lead,
        kinds: p.kinds,
        changes: p.changes,
      });
      return notificationDialog();
    }
    case "assistant":
      await assistantsCenter(true);
      break;
    case "assistants":
      await assistantsCenter(false);
      break;
    case "reconnect-oauth": {
      const setup = ensure(dialog.querySelector<HTMLElement>(".oauth-setup"));
      const client = dialog
        .querySelector<Center>(".assistant-center")
        ?.credentials.find((c) => c.id === id)?.clientId;
      const choice = Array.from(setup.querySelectorAll<HTMLButtonElement>("[data-client]")).find(
        (b) => b.dataset.client === client,
      );
      if (choice) {
        choice.click();
        break;
      }
      const target =
        setup.querySelector<HTMLInputElement>("[data-link]") ||
        ensure(setup.querySelector<HTMLElement>("summary, button"));
      if (target.tagName === "SUMMARY") ensure(target.closest<HTMLDetailsElement>("details")).open = true;
      target.focus({ preventScroll: true });
      setup.scrollIntoView({ block: "center" });
      break;
    }
    case "revoke-assistant":
    case "revoke-account-assistant":
      await updateConnections(ensure(dialog.querySelector<Center>(".assistant-center")), id);
      break;
    case "share":
      shareDialog();
      break;
    case "copy-link":
      await copyDialogLink(id);
      break;
    case "trip-settings":
      tripSettings();
      break;
    case "trip-delete-review":
      return dialogStep(
        () =>
          modal(
            tr("Borrar el viaje"),
            <>
              <p>
                {tr(
                  "Se borra para todas las personas del viaje, con sus reservas, documentos, ideas, notas, costes y avisos. No se puede deshacer.",
                )}
              </p>
              {form(
                "trip-delete",
                control(
                  "title",
                  tr("Escribe «{title}» para confirmar", { title: currentTrip().title }),
                  "text",
                  "",
                  true,
                  { autoComplete: "off" },
                ),
                tr("Borrar viaje"),
              )}
            </>,
          ),
        tr("Volver a los datos del viaje"),
        trigger,
      );
    case "share-create":
    case "share-revoke":
      await api(route("/share"), { revoke: action === "share-revoke" });
      await refresh();
      shareDialog();
      break;
    case "trip-access": {
      const trip = currentTrip().id;
      const fromDialog = dialog.open;
      await refresh();
      if (currentTrip().id === trip && (!fromDialog || (dialog.open && trigger.isConnected))) accessDialog();
      break;
    }
    case "access-confirm":
      return confirmAccess(id, trigger);
    case "invite":
      inviteDialog(id);
      break;
    case "offline":
      offlineDialog();
      break;
  }
}

export async function activateAction({ currentTarget: el }: React.MouseEvent<HTMLButtonElement>) {
  if (!dialog.open)
    workspace.dialogOrigin =
      el.closest<HTMLDetailsElement>(".trip-menu,.journey-more")?.querySelector<HTMLElement>("summary") || el;
  // Las pestañas sobreviven al cambio de vista. Deshabilitarlas incluso un
  // instante mueve el foco a body antes de que React termine de actualizar.
  if (el.dataset.action !== "tab") el.disabled = true;
  try {
    await runAction(ensure(el.dataset.action), el.dataset.id, el);
  } catch (error) {
    showError(error);
  } finally {
    el.disabled = false;
    if (!dialog.open && workspace.dialogOrigin === el) workspace.dialogOrigin = null;
  }
}
