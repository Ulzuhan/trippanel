import { dialog, reviewForms, workspace } from "./workspace";
import { type Editor, type Trail } from "./forms";
import { ensure } from "./client";
import { type ReactNode, useLayoutEffect, useState } from "react";
import { renderInto } from "./dom";
import { button } from "./ui";
import { tr } from "./i18n";
export function keepReviewForm() {
  const review = dialog.querySelector<Editor>("form[data-review-key]");
  if (review) reviewForms.set(ensure(review.dataset.reviewKey), review);
}
export function finishReviewForm(review: HTMLFormElement | null) {
  if (!review?.dataset.reviewKey) return;
  reviewForms.delete(review.dataset.reviewKey);
  delete review.dataset.reviewKey;
}
export function modal(title: string, content: ReactNode) {
  keepReviewForm();
  const opened = dialog.open;
  if (!opened && !workspace.dialogOrigin)
    workspace.dialogOrigin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const host = document.createElement("div");
  host.id = "dialog-body";
  dialog.replaceChildren(host);
  renderInto(
    host,
    <>
      <header>
        <h2 id="dialog-title" tabIndex={-1} data-long-title={title.length > 64 ? "" : undefined}>
          {title}
        </h2>
        {button("close", tr("Cerrar"), "modal-close", "", { symbol: "close", name: tr("Cerrar") })}
      </header>
      <div data-dialog-nav="" style={{ display: "contents" }} />
      <div data-dialog-status="" style={{ display: "contents" }}></div>
      <div className="error" role="alert" tabIndex={-1}></div>
      {content}
      <div data-dialog-extra="" style={{ display: "contents" }} />
    </>,
  );
  if (opened) {
    dialog.scrollTop = 0;
    ensure(dialog.querySelector<HTMLElement>("h2")).focus({ preventScroll: true });
  } else {
    // WebKit can keep focus on the preceding tab when a button is tapped.
    // Remember that element separately from the action that opened the dialog.
    workspace.nativeDialogOrigin = document.activeElement;
    dialog.showModal();
  }
}
export function dialogStep(open: () => void, label: string, trigger: HTMLElement) {
  if (!dialog.open) return open();
  const body = ensure(dialog.querySelector<HTMLElement>("#dialog-body"));
  const position = dialog.scrollTop;
  open();
  setDialogBack(label, () => {
    keepReviewForm();
    dialog.replaceChildren(body);
    dialog.scrollTop = position;
    trigger.focus({ preventScroll: true });
  });
}
// A nested review keeps its own return path, scroll position and unsaved input.
interface DialogState {
  onSync?: () => Promise<void>;
  inbox?: import("./Inbox").InboxPosition;
  directory?: Trail;
  returnToFile?: () => Promise<void>;
}
const steps = new WeakMap<HTMLElement, DialogState>();
export function dialogState() {
  const body = ensure(dialog.querySelector<HTMLElement>("#dialog-body"));
  let state = steps.get(body);
  if (!state) {
    state = {};
    steps.set(body, state);
  }
  return state;
}
// The trip poll can also refresh a read-only part of the open sheet. Keep
// React state, draft inputs and focus. Never reuse a late response in another
// dialog, even when the user returns to this trip in the meantime.
export function useDialogData<T>(initial: T, read: (active: () => boolean) => Promise<T>) {
  const [value, setValue] = useState(initial);
  useLayoutEffect(() => {
    const state = dialogState(),
      body = dialog.firstElementChild,
      trip = workspace.trip?.id;
    const sync = async () => {
      const generation = workspace.loadGeneration,
        run = ++serial;
      const active = () =>
        dialog.open &&
        dialog.firstElementChild === body &&
        workspace.trip?.id === trip &&
        generation === workspace.loadGeneration &&
        run === serial;
      const next = await read(active);
      if (active()) setValue(next);
    };
    let serial = 0;
    state.onSync = sync;
    return () => {
      serial++;
      if (state.onSync === sync) delete state.onSync;
    };
  }, []);
  return value;
}
export function setDialogBack(label: string, onBack: () => void, focus = false) {
  const nav = ensure(dialog.querySelector<HTMLElement>("[data-dialog-nav]"));
  renderInto(
    nav,
    <button
      type="button"
      data-dialog-back=""
      className={focus ? undefined : "text-btn step-back"}
      onClick={onBack}
    >
      {label}
    </button>,
  );
  if (focus) nav.querySelector("button")?.focus();
}
