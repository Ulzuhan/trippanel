import { workspace, reviewForms, dialog } from "./workspace";
import { resetPlanner } from "./map";
import { render } from "./navigation";
import { api } from "./client";
import { bindProfile } from "./device/vault";
import { forgetDrafts } from "./share-cost-draft";
export function forgetAccount() {
  forgetDrafts();
  if (workspace.deviceProfile) void bindProfile("", workspace.deviceProfile).catch(() => {});
  workspace.deviceProfile = "";
  ++workspace.loadGeneration;
  workspace.viewSession = null;
  workspace.trip = null;
  workspace.trips = [];
  reviewForms.clear();
  workspace.signedIn = false;
  resetPlanner();
  if (dialog.open) dialog.close();
  document.getElementById("dialog-body")!.replaceChildren();
  document.getElementById("feedback")!.textContent = "";
  document.title = "TripPanel";
  render();
}
export function leaveAccount() {
  history.replaceState(null, "", "/");
  forgetAccount();
}
export async function enterAccount(create = false) {
  const invite = new URLSearchParams(location.hash.slice(1)).get("invite") || "";
  const query = new URLSearchParams(location.search);
  const view = query.get("vista");
  const { url } = await api<{ url: string }>("/api/auth/login", {
    invite,
    create,
    trip: query.get("viaje") || "",
    view,
    changes: view === "cambios", // Both published 0.2 releases use this flag when returning from Account.
  });
  location.assign(url);
}
