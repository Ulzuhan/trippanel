import { renderInto } from "./dom";
import { tr } from "./i18n";
import { type AppError } from "./model";
import { workspace, dialog } from "./workspace";
import { forgetAccount } from "./account";
export function ensure<T>(value: T | undefined | null): T {
  if (value == null) throw new Error(tr("La reserva ha cambiado. Vuelve a abrirla."));
  return value;
}
export const asError = (reason: unknown): AppError =>
  reason instanceof Error ? reason : new Error(String(reason));
let feedbackTimer: number;
export async function api<T = void>(path: string, data?: unknown): Promise<T> {
  const sessionAtStart = workspace.viewSession;
  const options =
    data === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        };
  let response;
  try {
    response = await fetch(path, options);
  } catch (error) {
    if (error instanceof TypeError)
      throw new TypeError(tr("Sin respuesta de TripPanel. Comprueba la conexión y vuelve a intentarlo."));
    throw error;
  }
  const body: unknown = await response.json();
  if (sessionAtStart !== workspace.viewSession) throw new Error(tr("La sesión ha cambiado."));
  if (!response.ok) {
    if (response.status === 401 && workspace.accountMode && workspace.signedIn) forgetAccount();
    const problem = body as { error?: string; review?: unknown } | null;
    throw Object.assign(new Error(problem?.error || tr("No se pudo completar la operación.")), {
      status: response.status,
      review: problem?.review,
    });
  }
  return body as T;
}
export function feedback(message: string) {
  const box = document.getElementById("feedback")!;
  box.textContent = message;
  clearTimeout(feedbackTimer);
  feedbackTimer = window.setTimeout(() => (box.textContent = ""), 5000);
}
export function showError(reason: unknown) {
  const error = reason instanceof Error ? reason : new Error(String(reason));
  if (dialog.open) {
    const summary = ensure(dialog.querySelector<HTMLElement>(".error"));
    renderInto(summary, error.message);
    summary.focus();
  } else {
    feedback(error.message);
  }
}
export async function asBase64(file: File) {
  if (file.size > 4 * 1024 * 1024) {
    throw new Error(tr("El archivo debe ocupar como máximo 4 MiB."));
  }
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(tr("No se pudo leer el archivo.")));
    reader.readAsDataURL(file);
  });
  return url.split(",")[1];
}
