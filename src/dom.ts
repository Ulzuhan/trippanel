import { type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";

// A standalone HTML copy has several independent interactive regions.
// Keep the printed itinerary and its links readable without hydration.
const roots = new WeakMap<Element, Root>();
export function renderInto(container: Element, view: ReactNode) {
  let root = roots.get(container);
  if (!root) {
    root = createRoot(container);
    roots.set(container, root);
  }
  flushSync(() => root.render(view));
}
export function download(name: string, content: unknown) {
  const link = document.createElement("a");
  const text = typeof content === "string";
  const blob = new Blob([text ? content : JSON.stringify(content)], {
    type: text ? "text/plain;charset=utf-8" : "application/json",
  });
  link.download = name;
  link.href = URL.createObjectURL(blob);
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
export function replaceView(target: Element, view: ReactNode) {
  const host = document.createElement("div");
  host.style.display = "contents";
  target.replaceWith(host);
  renderInto(host, view);
}
export function appendView(target: Element, view: ReactNode) {
  const host = document.createElement("div");
  host.style.display = "contents";
  target.append(host);
  renderInto(host, view);
}
