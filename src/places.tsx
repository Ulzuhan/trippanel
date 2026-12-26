import { useState, useRef, useId, useEffect } from "react";
import { tr, locale } from "./i18n";
import { control, Icon } from "./ui";
import type { Position } from "./model";

export type LocalPlace = Position & {
  kind: "city" | "airport" | "port";
  name: string;
  code: string;
  country: string;
  words: string[];
};
const fold = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const region = new Intl.DisplayNames([locale()], { type: "region" });
const kindNames = { city: tr("Ciudad"), airport: tr("Aeropuerto"), port: tr("Puerto") };
let catalog: Promise<LocalPlace[]> | undefined;
export function places() {
  // Only request the static file, never send queries or trip details to a geocoder.
  return (catalog ??= fetch("/places.tsv")
    .then(async (response) => {
      if (!response.ok) throw new Error();
      const list: LocalPlace[] = [];
      for (const line of (await response.text()).split("\n")) {
        const [kind, name, country, lat, lon, code, aliases] = line.split("\t");
        if (kind !== "city" && kind !== "port" && kind !== "airport") continue;
        list.push({
          kind,
          name,
          country,
          code,
          lat: Number(lat),
          lon: Number(lon),
          words: [name, code, ...aliases.split("|")].filter(Boolean).map(fold),
        });
      }
      return list;
    })
    .catch((error) => {
      catalog = undefined;
      throw error;
    }));
}

export function matches(list: LocalPlace[], text: string, kind?: LocalPlace["kind"], exact = false) {
  // A typed prefix disambiguates a place without changing the booking field's free text.
  const qualifier = /^(.+),\s*([a-z]{2})\s*$/i.exec(text);
  const raw = fold(qualifier?.[1] || text);
  const country = qualifier?.[2]?.toUpperCase();
  const airport =
    /^(?:aeropuerto(?: de)?|aeroport(?: de)?|airport|flughafen) (.+)$|^(.+) (?:airport|flughafen)$/;
  const port = /^(?:puerto de|muelle de|port of|port de|hafen) (.+)$|^(.+) (?:port|pier|harbour)$/;
  const scope =
    (!kind || kind === "airport") && airport.test(raw)
      ? "airport"
      : (!kind || kind === "port") && port.test(raw)
        ? "port"
        : kind;
  const qualified = scope === "airport" ? airport.exec(raw) : scope === "port" ? port.exec(raw) : null;
  const q = qualified?.[1] || qualified?.[2] || raw;
  if (q.length < 2) return [];
  const results: LocalPlace[][] = [[], [], [], [], []];
  for (const p of list) {
    if ((scope && p.kind !== scope) || (country && p.country !== country)) continue;
    const rank =
      p.code && p.code.toLowerCase() === q
        ? 0
        : p.words[0] === raw || p.words[0] === q
          ? 1
          : p.words.includes(q)
            ? 2
            : p.words.some((w) => w.startsWith(q))
              ? 3
              : q.length > 2 && p.words.some((w) => w.includes(q))
                ? 4
                : -1;
    if (rank >= 0 && (!exact || rank <= 2) && results[rank].length < 6) results[rank].push(p);
  }
  return results.flat().slice(0, 5);
}

const placeDescription = (p: LocalPlace) =>
  kindNames[p.kind] + " · " + (/^[A-Z]{2}$/.test(p.country) ? region.of(p.country) : p.country);
export function exactPlaces(list: LocalPlace[], { name, kind }: { name: string; kind: string }) {
  const type = kind === "flight" ? "airport" : ["ferry", "cruise"].includes(kind) ? "port" : "city";
  return matches(list, name, type, true);
}
export function PlaceChoices({
  name,
  kind,
  pick,
}: {
  name: string;
  kind: string;
  pick: (p: LocalPlace) => void;
}) {
  const [items, set] = useState<LocalPlace[]>([]);
  useEffect(() => {
    let active = true;
    void places()
      .then((list) => {
        if (active) set(exactPlaces(list, { name, kind }));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [name, kind]);
  if (items.length < 2) return null;
  return (
    <div className="tp-place-choices">
      <p>{tr("Hay varios lugares con este nombre. Elige uno o marca el punto en el mapa.")}</p>
      {items.map((item) => (
        <button
          type="button"
          key={[item.kind, item.name, item.lat, item.lon].join("/")}
          onClick={() => pick(item)}
        >
          <span>
            <b>{item.name}</b>
            <small>{placeDescription(item)}</small>
          </span>
          {item.code && <strong>{item.code}</strong>}
        </button>
      ))}
    </div>
  );
}

export function PlaceSearch({
  field,
  label,
  kind,
  onPick,
}: {
  field?: string;
  label: string;
  kind?: LocalPlace["kind"];
  onPick?: (point: LocalPlace) => void;
}) {
  const [items, setItems] = useState<LocalPlace[]>([]);
  const [active, setActive] = useState(-1);
  const [info, setInfo] = useState("");
  const id = useId();
  const host = useRef<HTMLDivElement>(null);
  const request = useRef(0);
  function close() {
    request.current++;
    setActive(-1);
    setItems([]);
    setInfo("");
  }
  async function search(text: string) {
    close();
    if (text.trim().length < 2) return;
    const number = request.current;
    try {
      const entries = matches(await places(), text, kind);
      if (number !== request.current) return;
      setItems(entries);
      if (!entries.length && !field) setInfo(tr("Sin resultados. Puedes marcar el punto en el mapa."));
    } catch {
      if (number === request.current && !field) setInfo(tr("Catálogo no disponible. Elige un punto en el mapa."));
    }
  }
  function select(p: LocalPlace) {
    const input = host.current?.querySelector("input");
    if (!input) return;
    input.value = field ? p.code || p.name + ", " + p.country : "";
    close();
    input.focus();
    onPick?.(p);
    if (field) input.dispatchEvent(new Event("change", { bubbles: true }));
  }
  const expanded = items.length > 0;
  return (
    <div
      className={"place-search" + (field ? " booking-location" : "")}
      ref={host}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) close();
      }}
    >
      {control(field || "", label, "text", "", !!field, {
        autoComplete: "off",
        role: "combobox",
        "aria-controls": id,
        "aria-expanded": expanded,
        "aria-autocomplete": "list",
        "aria-activedescendant": active >= 0 ? id + active : undefined,
        placeholder: field ? undefined : tr("Ciudad, puerto o código de aeropuerto"),
        onInput: (e) => void search(e.currentTarget.value),
        onKeyDown: (e) => {
          if (e.key === "Escape" && (expanded || info)) {
            e.preventDefault();
            e.stopPropagation();
            close();
          }
          if (expanded && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            const next =
              active < 0
                ? e.key === "ArrowDown"
                  ? 0
                  : items.length - 1
                : (active + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
            setActive(next);
            document.getElementById(id + next)?.scrollIntoView({ block: "nearest" });
          }
          if (e.key === "Enter" && (!field || expanded)) {
            e.preventDefault();
            if (active >= 0) select(items[active]);
            else if (
              items.length === 1 ||
              (items[0]?.code &&
                items[0].code.toLowerCase() === fold(e.currentTarget.value) &&
                items.filter((p) => p.code === items[0].code).length === 1)
            )
              select(items[0]);
            else if (expanded) setInfo(tr("Selecciona un resultado para confirmar el lugar."));
          }
        },
      })}
      <div role="listbox" aria-label={tr("Lugares sugeridos")} id={id} hidden={!expanded}>
        {items.map((p, index) => (
          <div
            role="option"
            key={index}
            id={id + index}
            aria-selected={index === active}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => select(p)}
          >
            <Icon name={p.kind === "airport" ? "flight" : p.kind === "port" ? "ferry" : "pin"} />
            <span>
              <strong>{p.name}</strong>
              <small>{placeDescription(p)}</small>
            </span>
            {p.code && <b>{p.code}</b>}
          </div>
        ))}
      </div>
      {info && <small role="status">{info}</small>}
    </div>
  );
}

export function CatalogCredits() {
  return (
    <small className="geo-credits">
      <a href="https://www.geonames.org/" target="_blank" rel="noreferrer">
        GeoNames
      </a>
      {" · "}
      <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">
        CC BY 4.0
      </a>
      {" · "}
      <a href="https://ourairports.com/data/" target="_blank" rel="noreferrer">
        OurAirports
      </a>
      {" · "}
      <a href="https://msi.nga.mil/Publications/WPI" target="_blank" rel="noreferrer">
        NGA WPI
      </a>
    </small>
  );
}
