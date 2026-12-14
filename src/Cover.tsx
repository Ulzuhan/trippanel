import { useLayoutEffect, useRef } from "react";
import { paint as drawCover } from "./art";

// Una sola pareja de observadores para toda la galería. El identificador se
// utiliza como semilla local. El título se muestra aun si no hay canvas.
function paint(target: Element) {
  if (target instanceof HTMLCanvasElement && target.isConnected) {
    drawCover(target, target.dataset.art ?? "");
  }
}

const sizes =
  typeof ResizeObserver === "function"
    ? new ResizeObserver((items) => items.forEach(({ target }) => paint(target)))
    : null;
const visible =
  typeof IntersectionObserver === "function" && sizes
    ? new IntersectionObserver(
        (items) => {
          for (const { target, isIntersecting } of items) {
            if (isIntersecting && target.isConnected) sizes.observe(target);
            else sizes.unobserve(target);
          }
        },
        { rootMargin: "120px" }
      )
    : null;

export function Cover({ seed, eager = false }: { seed: string; eager?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    if (eager || !visible) {
      paint(canvas);
      sizes?.observe(canvas);
    } else visible.observe(canvas);
    return () => {
      visible?.unobserve(canvas);
      sizes?.unobserve(canvas);
    };
  }, [seed, eager]);
  return <canvas aria-hidden="true" data-art={seed} ref={ref} />;
}
