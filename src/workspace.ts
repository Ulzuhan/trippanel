import { type Summary, type Trip, type Tab, type Mode, type Marker } from "./model";
import { tr } from "./i18n";
// The active session belongs to this browser tab. Never store credentials here.
class Workspace {
  trips: Summary[] = [];
  trip: Trip | null = null;
  tab: Tab = "Hoy";
  mine = true;
  airportMode = false;
  accountMode = false;
  signedIn = false;
  accountUrl = "";
  viewSession: string | null = null;
  deviceProfile = "";
  lastSync: Date = new Date();
  syncFailed = false;
  loadGeneration = 0;
  dialogOrigin: HTMLElement | null = null;
  nativeDialogOrigin: Element | null = null;
  planDay = "";
  planMode: Mode = "bookings";
  mapOpen = false;
  mapLocationsOpen = false;
  streetMode = false;
  selectedStop = "";
  chosenStop = "";
  focusStop = "";
  mapZoom = 1;
  visibleStops: Marker[] = [];
  checklistPatch: unknown = null;
  notesDay = "";
}
export const workspace = new Workspace();
export const app = document.getElementById("app")!;
export const dialog = document.querySelector<HTMLDialogElement>("#dialog")!;
export const tripsUrl = "/?vista=mis-viajes";
export function currentTrip() {
  if (!workspace.trip) throw new Error(tr("Viaje no disponible."));
  return workspace.trip;
}
export const accountChannel =
  typeof BroadcastChannel === "function" ? new BroadcastChannel("trippanel-account") : null;
export const compactHeader = matchMedia("(max-width: 1020px)");
export const reviewForms = new Map<string, HTMLFormElement>();
export const route = (suffix: string) => `/api/trips/${currentTrip().id}${suffix}`;
export const me = () => currentTrip().members.find((member) => member.id === currentTrip().me)!;
export const nameOf = (id: string) => currentTrip().members.find((member) => member.id === id)?.name ?? "";
export const narrowMap = window.matchMedia("(max-width: 740px)");
export const darkMap = window.matchMedia("(prefers-color-scheme: dark)");
