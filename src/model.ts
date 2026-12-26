export type Fields = Record<string, string>;
export type Tab = "Hoy" | "Viaje" | "Cambios" | "Billetes";
export type Mode = "bookings" | "planned" | "ideas" | "checklist";
export interface Position {
  lat: number;
  lon: number;
}
export interface Place extends Position {
  suggested?: string;
  category?: string;
  version: number;
}
export type Places = Record<string, Record<string, Place>>;
export interface Stop {
  key: string;
  booking?: string;
  slot?: string;
  name: string;
  address?: string;
  day: string;
  hour: string;
  type: string;
  lat: number | null;
  lon: number | null;
  version?: number;
  editable?: boolean;
  suggested?: string;
  editKey?: string;
  stayUntil?: string;
  inPortUntil?: string;
}
export type Located = Stop & Position & { number: number };
export type Marker = Located | (Stop & { number: null });
export interface Pin {
  cx: number;
  cy: number;
  number: number;
  key: string;
}
export interface StreetProvider {
  origin: string;
  tiles: string;
  host: string;
}
export interface Attachment {
  id: string;
  name: string;
  travelers: string[];
  previous?: boolean;
  issuedRevision?: number;
  mediaType?: string;
  canReplace?: boolean;
  version: number;
}
export interface Booking {
  id: string;
  kind: string;
  date: string;
  from: string;
  to: string;
  location: string;
  arriveDate: string;
  depart: string;
  arrive: string;
  bagDropDate: string;
  bagDropCloses: string;
  checkIn: string;
  checkOutDate: string;
  provider: string;
  platform: string;
  flightNumber: string;
  trainNumber: string;
  ship: string;
  trackingNumber: string;
  trackingDate: string;
  source: string;
  travelers: string[];
  revision: number;
  contributor: string;
  ticketChanged?: boolean;
  canPropose?: boolean;
  cancelled?: boolean;
  booker?: { member: string; version: number };
  arrivalTimezone?: string;
  departurePier?: string;
  arrivalPier?: string;
  departureTimezone: string;
  departureTerminal: string;
  arrivalTerminal: string;
  multiLeg?: { id: string; position: number; count: number };
  portCall?: { next: string; overlap: boolean; date: string; depart: string };
  private?: {
    attachment?: string;
    documents?: Attachment[];
    links?: { kind: string; url: string }[];
    locator?: string;
    address?: string;
    url?: string;
    cabin?: string;
    baggageAllowance?: string;
    seat?: string;
    pickupInstructions?: string;
    returnInstructions?: string;
    partySize?: string;
    groupLocator?: string;
    note?: string;
  };
}
export interface Member {
  id: string;
  name: string;
  role: string;
  joined: number;
  invited?: number;
  withdrawn?: number;
  accessVersion?: number;
}
export interface Change {
  id: string;
  booking: string;
  status: string;
  kind: string;
  base: number;
  revisit?: "undo" | "reopen";
  patch: Fields;
  previous: Fields;
  source: string;
  subject: string;
  actor: string;
  received: string;
  body: string;
  automatic: boolean;
  receipt: string;
}
export interface Connection {
  day?: string;
  arriving: string;
  departing: string;
  gross: number;
  minimum: number | null;
  maximum: number | null;
  impact: string;
  margin: string;
  source: string;
  version: number;
}
export interface ImportEntry {
  id: string;
  created: number;
  label: string;
  ext: string;
}
export interface Cost {
  id: string;
  booking: string;
  name: string;
  label: string;
  amount: string;
  currency: string;
  shared: boolean;
  day: string;
  version: number;
  owner: string;
}
export interface ChecklistItem {
  name: string;
  id: string;
  title: string;
  kind: string;
  day: string;
  assignee: string;
  owner: string;
  shared: boolean;
  version: number;
  done: boolean;
}
export interface Idea {
  id: string;
  name: string;
  note: string;
  owner: string;
  day: string;
  shared: boolean;
  version: number;
  myVote: string;
  votesNo: number;
  votesYes: number;
  lat: number | null;
  lon: number | null;
}
export interface Gap {
  start: string;
  end: string;
  kind: string;
  day: string;
  from: string;
  to: string;
  travelers: string[];
}
export interface MailHeader {
  id: string;
  state: string;
  received: string;
  subject: string;
  verified: boolean;
  booking: string;
  change_id?: string;
  origin?: string;
  repeats?: number;
  lastReceived?: string;
  lastOrigin?: string;
  historical?: boolean;
  related?: number;
}
export interface Mail extends MailHeader {
  body: string;
  sender: string;
}
export interface Summary {
  id: string;
  title: string;
  date: string;
  timezone: string;
  owner: boolean;
  role: string;
}
export interface Trip extends Summary {
  tabUpOrigin?: string;
  documentVersion?: number;
  me: string;
  members: Member[];
  demo: boolean;
  demoClock: string;
  bookings: Booking[];
  cancelled?: Booking[];
  planned: Booking[];
  bookingInstants: Record<string, Record<string, number | null>>;
  proposalInstants: Record<string, Record<string, number | null>>;
  changes: Change[];
  connections: Connection[];
  costs: { entries: Cost[]; totals: Record<string, Fields> };
  ideas: Idea[];
  gaps: Gap[];
  checklist: ChecklistItem[];
  places: Places;
  streetMap: StreetProvider;
  routingAvailable: boolean;
  pendingMail: Mail[];
  moreMail: boolean;
  moreImports: boolean;
  imports: ImportEntry[];
  notices: string[];
  share: string;
  nextMessage: string;
  channels?: { forwarding: boolean; imap: boolean; email?: boolean; push?: boolean };
  offlineCopy?: { version: string; owner: string };
}
export interface Navigation {
  trip?: string;
  day?: string;
  mode?: Mode;
  mine?: boolean;
  airport?: boolean;
  fromToday?: boolean;
}
export interface AgendaRow {
  b: Booking;
  day: string;
  time: string;
  arrival: boolean;
  ongoing: boolean;
  title: string;
  before: (string | boolean)[];
  arriveNote: string | boolean;
  travelers: string;
}
export interface Milestone {
  b: Booking;
  key: string;
  label: string;
  day: string;
  slot: string;
  when: string;
  stamp: string;
  instant: number | null;
}
export interface Note {
  id: string;
  title: string;
  body: string;
  owner: string;
  version: number;
  shared: boolean;
  day: string;
}
export interface Credential {
  clientId?: string;
  accountWide: boolean;
  trip: string;
  tripTitle: string;
  kind: string;
  id: string;
  label: string;
  scopes: string[];
  effectiveScopes?: string[];
  checked?: number;
  status: string;
  recovery: string;
  expires: number;
  used: number;
  account: boolean;
  oauth: boolean;
}
export interface Preferences {
  address: string;
  available: boolean;
  changes: boolean;
  delivery: string;
  key: string;
  kinds: string[];
  lead: number;
  state: string;
}

export interface Draft {
  fileIndex: number | string;
  channel: string;
  url: string;
  text: string;
  id: string;
  format: string;
  booking: string;
  fields: DraftFields;
  summary: string;
  label: string;
  source: string;
  mail: string;
}
export interface DraftFields {
  kind?: string;
  date?: string;
  additionalLegs?: DraftFields[];
  travelers?: string[];
  location?: string;
  commonLocator?: string;
  summary?: string;
  address?: string;
  bagDropReview?: string;
}
export interface LegInput {
  fields: Fields;
  travelers: string[];
}
export interface Boarding {
  state: string;
  fields: Fields;
  timezone: string;
  departureChangeMinutes: number;
  match: string;
  originDay: string;
}
export interface Wallet {
  version: number;
  apple: boolean;
  google: boolean;
}
export interface Imap {
  host: string;
  source?: {
    id: string;
    automatic: boolean;
    issue: string;
    skipped: number;
    processed: number;
    folder: string;
    username: string;
    available: boolean;
    checked: number;
    status: string;
  };
}
export interface CopyState {
  time: number;
  selected: number[];
  format: string;
  version: string;
  stale: boolean;
}
export interface AppError extends Error {
  status?: number;
  review?: { bookings: string[]; legPositions?: number[]; confirmDistinct: string };
}

export interface Session {
  deviceProfile?: string;
  deviceTrips?: Record<string, number>;
  trips: Summary[];
  mode: string;
  authenticated: boolean;
  accountUrl: string;
  viewSession: string;
}
