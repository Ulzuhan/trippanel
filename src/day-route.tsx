import { useRef, useState, type SubmitEvent, type ReactNode } from "react";
import { locale, tr } from "./i18n";
import type { Connection, Position } from "./model";
import { download } from "./dom";
export function directMetres(a: Position, b: Position) {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, h))));
}

export function shortest(matrix: (number | null)[][]) {
  const end = matrix.length - 1,
    visits = end - 1;
  if (visits < 0 || visits > 8) throw new Error(tr("Elige hasta ocho visitas intermedias."));
  const states = 1 << visits;
  const cost = new Float64Array(states * end);
  const next = new Int8Array(cost.length);
  next.fill(-1);
  // cost[remaining, here] is the minimum cost from here through remaining to the destination.
  for (let here = 0; here < end; here++) cost[here] = matrix[here][end] ?? Infinity;
  for (let remaining = 1; remaining < states; remaining++) {
    for (let here = 0; here < end; here++) {
      const at = remaining * end + here;
      cost[at] = Infinity;
      for (let i = 0; i < visits; i++) {
        const bit = 1 << i;
        if (!(remaining & bit) || matrix[here][i + 1] == null) continue;
        const total = matrix[here][i + 1]! + cost[(remaining ^ bit) * end + i + 1];
        if (total < cost[at]) {
          cost[at] = total;
          next[at] = i;
        }
      }
    }
  }
  let remaining = states - 1,
    here = 0;
  const total = cost[remaining * end];
  if (!Number.isFinite(total)) return null;
  const order = [here];
  while (remaining) {
    const i = next[remaining * end + here];
    here = i + 1;
    order.push(here);
    remaining ^= 1 << i;
  }
  return { order: [...order, end], total };
}

export interface Point {
  key: string;
  day: string;
  name: string;
  type: string;
  hour?: string;
  lat: number | null;
  lon: number | null;
  revision?: number;
}
export interface Directions {
  seconds: (number | null)[][];
  dataset: string;
  openStreetMap: boolean;
}
export type Driving = (day: string, points: Point[]) => Promise<Directions>;
interface Props {
  points: Point[];
  initialDay?: string;
  driving?: Driving | null;
  connections?: Connection[];
}
function pointLabel(p: Point) {
  return [p.name, p.type === "Idea" ? tr("Idea") : p.type, p.hour].filter(Boolean).join(" · ");
}
export function DayRoute({ points, initialDay, driving, connections = [] }: Props) {
  const groups = new Map<string, (Point & Position)[]>();
  for (const p of points) {
    if (p.lat == null || p.lon == null || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue;
    const list = groups.get(p.day) ?? [];
    list.push({ ...p, lat: p.lat, lon: p.lon });
    groups.set(p.day, list);
  }
  const days = [...groups.keys()].filter((d) => groups.get(d)!.length >= 2).sort();
  const [day, setDay] = useState(initialDay && days.includes(initialDay) ? initialDay : days[0]);
  if (!days.length)
    return <p>{tr("Marca al menos dos paradas del mismo día en el mapa para calcular el recorrido.")}</p>;
  return (
    <RouteForm
      key={day}
      items={groups.get(day)!}
      day={day}
      days={days}
      setDay={setDay}
      driving={driving}
      connections={connections}
    />
  );
}
function RouteForm({
  items,
  day,
  days,
  setDay,
  driving,
  connections,
}: {
  items: (Point & Position)[];
  day: string;
  days: string[];
  setDay: (day: string) => void;
  driving?: Driving | null;
  connections: Connection[];
}) {
  const ideas = items.filter((p) => p.type === "Idea");
  const [start, setStart] = useState(items[0].key);
  const [end, setEnd] = useState(
    (items.filter((p) => p.type !== "Idea" && p.key !== items[0].key).at(-1) || items.at(-1)!).key
  );
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ReactNode>(null);
  const generation = useRef(0);
  const mode = useRef<HTMLSelectElement>(null);
  function reset() {
    generation.current++;
    setBusy(false);
    setResult(null);
  }
  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    event.stopPropagation();
    const form = event.currentTarget;
    const token = ++generation.current;
    const road = mode.current?.value === "driving";
    try {
      const selected = new FormData(form).getAll("stop").map(String);
      if (selected.length > 8) throw new Error(tr("Selecciona como máximo ocho visitas intermedias."));
      if (start === end && !selected.length)
        throw new Error(tr("Añade una visita para volver al punto de partida."));
      const keys = [start, ...selected, end];
      const ordered = keys.map((k) => items.find((p) => p.key === k)!);
      const finish = ordered.at(-1)!;
      if (ordered[0].hour && finish.hour && ordered[0].hour > finish.hour)
        throw new Error(tr("La reserva de destino tiene una hora anterior a la de partida."));
      setBusy(true);
      const response = road && driving ? await driving(day, ordered) : null;
      if (generation.current !== token || !form.isConnected) return;
      const matrix = response ? response.seconds : ordered.map((a) => ordered.map((b) => directMetres(a, b)));
      const best = shortest(matrix);
      if (!best) throw new Error(tr("Ningún recorrido en coche conecta todas las visitas con estos extremos."));
      const unit = (n: number) =>
        road
          ? Math.ceil(n / 60) + " min"
          : (n / 1000).toLocaleString(locale(), { maximumFractionDigits: 2 }) + " km";
      const caption = road
        ? tr("Conducción estimada · {time}", { time: unit(best.total) })
        : tr("Distancia en línea recta · {distance}", { distance: unit(best.total) });
      const note = response
        ? tr("Mapa · {dataset}. Añade tiempo para las visitas y las esperas.", { dataset: response.dataset })
        : tr("Distancia geográfica entre puntos. Comprueba carreteras y ferries antes de salir.");
      const link = connections.find(
        (c) =>
          c.arriving + "/to" === start &&
          (!c.day || c.day === day) &&
          [c.departing + "/from", c.departing + "/bagDrop"].includes(end)
      );
      let timing = "";
      if (link) {
        timing = tr("Margen entre la llegada y la hora límite de la conexión · {minutes} min.", {
          minutes: link.gross,
        });
        if (road) {
          const left = link.gross - Math.ceil(best.total / 60);
          timing +=
            " " +
            (left >= 0
              ? tr("Quedan {minutes} min para visitas y esperas.", { minutes: left })
              : tr("El recorrido supera el margen en {minutes} min.", { minutes: Math.abs(left) }));
        }
      }
      const steps = best.order.map(
        (index, i) =>
          pointLabel(ordered[index]) +
          (i ? " · " + tr("{amount} desde la anterior", { amount: unit(matrix[best.order[i - 1]][index]!) }) : "")
      );
      const credit = "https://www.openstreetmap.org/copyright";
      const lines = [
        day,
        caption,
        note,
        timing,
        ...steps.map((s, i) => i + 1 + ". " + s),
        response?.openStreetMap ? "© OpenStreetMap contributors · " + credit : "",
      ].filter(Boolean);
      setResult(
        <>
          <h3>{tr("Recorrido propuesto")}</h3>
          <p>{caption}</p>
          <p>{note}</p>
          {timing && <p>{timing}</p>}
          <ol>
            {steps.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ol>
          {response?.openStreetMap && (
            <a href={credit} target="_blank" rel="noopener noreferrer">
              © OpenStreetMap contributors
            </a>
          )}
          <button type="button" onClick={() => download("recorrido-" + day + ".txt", lines.join("\n") + "\n")}>
            {tr("Guardar recorrido en texto")}
          </button>
        </>
      );
    } catch (error) {
      if (generation.current !== token || !form.isConnected) return;
      if (
        road &&
        error instanceof Error &&
        (error instanceof TypeError || ("status" in error && error.status === 503))
      ) {
        setResult(
          <>
            <p>{tr("No se ha podido consultar el tiempo de conducción.")}</p>
            <button
              type="button"
              onClick={() => {
                mode.current!.value = "direct";
                form.requestSubmit();
              }}
            >
              {tr("Calcular por distancia en línea recta")}
            </button>
          </>
        );
      } else setResult(error instanceof Error ? error.message : String(error));
    } finally {
      if (generation.current === token) setBusy(false);
    }
  }
  const options = items.map((p) => (
    <option key={p.key} value={p.key}>
      {pointLabel(p)}
    </option>
  ));
  const anchor = (p: Point) => p.key === start || p.key === end;
  return (
    <>
      <form className="day-route" onChange={reset} onSubmit={submit}>
        <label>
          {tr("Día del recorrido")}
          <select aria-label={tr("Día del recorrido")} value={day} onChange={(e) => setDay(e.target.value)}>
            {days.map((d) => (
              <option key={d}>{d}</option>
            ))}
          </select>
        </label>
        <label>
          {tr("Punto de partida")}
          <select aria-label={tr("Punto de partida")} value={start} onChange={(e) => setStart(e.target.value)}>
            {options}
          </select>
        </label>
        <label>
          {tr("Destino del recorrido")}
          <select aria-label={tr("Destino del recorrido")} value={end} onChange={(e) => setEnd(e.target.value)}>
            {options}
          </select>
        </label>
        <fieldset hidden={ideas.every(anchor)}>
          <legend>{tr("Visitas intermedias (hasta ocho)")}</legend>
          {ideas.map((p) => (
            <label key={p.key} className="check" hidden={anchor(p)}>
              <input
                type="checkbox"
                name="stop"
                value={p.key}
                defaultChecked={ideas.length <= 8}
                disabled={anchor(p)}
              />
              {p.name}
            </label>
          ))}
        </fieldset>
        <label>
          {tr("Ordenar por")}
          <select aria-label={tr("Ordenar por")} ref={mode}>
            <option value="direct">{tr("Distancia en línea recta")}</option>
            {driving && <option value="driving">{tr("Tiempo de conducción")}</option>}
          </select>
        </label>
        <button type="submit" disabled={busy}>
          {tr("Calcular recorrido")}
        </button>
      </form>
      <div aria-live="polite">{busy ? tr("Calculando el recorrido…") : result}</div>
    </>
  );
}
