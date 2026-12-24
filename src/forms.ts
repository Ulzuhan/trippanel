import { type Attachment, type Fields, type DraftFields } from "./model";
export interface Editor extends HTMLFormElement {
  elements: HTMLFormControlsCollection & Record<string, HTMLInputElement>;
  confirmDistinct?: string;
  applyTicketTimes: (fields: Fields) => void;
  documentState: {
    accessOnly: boolean;
    booking: string;
    old?: Attachment;
    trail?: Trail;
    path: string;
    requestId: string;
  };
  bookingChange: { booking: string; revision: number; operation: string };
  ideaReview: { patch: unknown; version: number };
  scheduleReview: { patch: unknown; version: number };
}
export function draftValue(fields: DraftFields, key: string) {
  const value = fields[key as keyof DraftFields];
  return typeof value === "string" ? value : "";
}
export interface DirectoryFilters {
  query?: string;
  person?: string;
  type?: string;
  tickets?: boolean;
}
export interface Trail {
  position: number;
  origin: string;
  filters: DirectoryFilters;
}
