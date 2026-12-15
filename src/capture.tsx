import { ensure, showError, feedback } from "./client";
import { modal, dialogStep } from "./dialog";
import { tr } from "./i18n";
import { form, button } from "./ui";
import { dialog, currentTrip } from "./workspace";
import { type Fields, type Draft } from "./model";
import { refresh } from "./navigation";
import { detail } from "./booking";
import { addBooking } from "./booking-form";
export function fileImportKind(file: File) {
  const extension = ensure(file.name.split(".").at(-1)).toLowerCase();
  if (["ics", "csv"].includes(extension)) return "calendar";
  if (["pdf", "png", "jpg", "jpeg"].includes(extension)) return "document";
  return extension === "eml" ? "mail" : "";
}
export function bookingImport() {
  modal(
    tr("Importar reservas"),
    <>
      {form(
        "booking-import",
        <>
          <label className="full">
            {tr("Archivos de la reserva")}
            <input
              type="file"
              name="files"
              accept=".pdf,.png,.jpg,.jpeg,.eml,.ics,.csv"
              aria-describedby="booking-import-limits"
              multiple
              required
            />
          </label>
          <p className="muted full" id="booking-import-limits">
            {tr(
              "Hasta 50 archivos. PDF, PNG, JPG y EML admiten 4 MiB por archivo. Los ICS y CSV admiten 512 KiB y 200 entradas."
            )}
          </p>
          <p className="muted full" role="status" data-import-selection="" hidden></p>
          <details className="full">
            <summary>{tr("Formato CSV")}</summary>
            <p>
              {tr(
                "Puedes cargar el itinerario exportado por Tripsy o el CSV del conversor de TripWaffle para TripIt. Para tu propia tabla, usa fechas AAAA-MM-DD y horas HH:MM."
              )}
            </p>
            <pre>id,tipo,fecha,origen,destino,salida ferry-1,ferry,2027-02-09,Bohol,Leyte,10:35</pre>
          </details>
        </>,
        tr("Preparar importación")
      )}
      <div className="actions entry-switch">
        {button("paste", tr("Pegar texto o enlace"), "text-btn")}
        {button("bulk-import", tr("Ver mis lotes"), "text-btn")}
      </div>
    </>
  );
  const input = ensure(dialog.querySelector<HTMLInputElement>('[name="files"]'));
  const selection = ensure(dialog.querySelector<HTMLElement>("[data-import-selection]"));
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    selection.hidden = !file;
    if (!file) return;
    const limits: Fields = {
      calendar: tr("Hasta 512 KiB y 200 entradas por archivo."),
      document: tr(
        "Hasta 4 MiB. En un PDF se revisan las cuatro primeras páginas. La lectura se realiza en este servidor."
      ),
      mail: tr("Hasta 4 MiB por correo."),
    };
    selection.textContent =
      input.files!.length === 1
        ? file.name + " · " + (limits[fileImportKind(file)] || tr("Formato no admitido."))
        : tr("{n} archivos seleccionados. Verás el progreso y podrás pausar el envío.", {
            n: input.files!.length,
          });
  });
}
export async function reviewCapturedBooking(source: Element | null, draft: Draft) {
  if (!source?.isConnected || !dialog.open) return;
  try {
    await refresh();
  } catch (error) {
    if (!source.isConnected || !dialog.open) return;
    if (draft.booking) {
      showError(error);
      return;
    }
    feedback(tr("El borrador está guardado. Puedes revisar sus datos aquí."));
  }
  if (!source.isConnected || !dialog.open) return;
  dialogStep(
    () => {
      if (draft.booking) {
        detail(draft.booking);
        feedback(
          currentTrip().cancelled?.some((b) => b.id === draft.booking)
            ? tr("Cancelada en TripPanel")
            : tr("Esta aportación ya está guardada en la reserva.")
        );
      } else {
        addBooking(draft);
      }
    },
    tr("Volver a la importación"),
    ensure(source.querySelector<HTMLButtonElement>("button.primary"))
  );
}
