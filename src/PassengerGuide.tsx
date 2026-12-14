import { useState, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
const nationalities = (
  "AD AE AG AO AR AT AU BB BE BF BG BH BI BJ BN BO BR BS BT BW BZ CA CD CF CG CH CI CL CM CO CR CV CY CZ " +
  "DE DJ DK DM DO EC EE ER ES ET FI FJ FM FR GA GB GD GH GM GN GQ GR GT GW GY HN HR HT HU ID IE IL IS IT JM JP KE KG KH KI " +
  "KM KN KR KW KZ LA LC LI LR LS LT LU LV MA MC MG MH ML MM MN MR MT MU MV MW MX MY MZ NA NE NI NL NO NP NZ OM PA PE PG " +
  "PL PT PW PY QA RO RU RW SA SB SC SE SG SI SK SM SN SR ST SV SZ TD TG TH TJ TM TN TR TT TV TZ UG US UY UZ VA VC VE VN VU WS ZA ZM ZW"
).split(" ");
const rules = {
  visas: ["Política de visados del Departamento de Asuntos Exteriores", "https://evisa.gov.ph/page/policy"],
  arrival: ["Registro oficial eTravel", "https://etravel.gov.ph/"],
  rights: [
    "Guía de derechos del Civil Aeronautics Board",
    "https://www.cab.gov.ph/summary-of-the-rights-of-air-passengers",
  ],
  law: [
    "Reglamento n.º 9 del CAB en Philippine Airlines (PDF, 7,4 MB)",
    "https://www.philippineairlines.com/content/dam/palportal/media/pdf/APBR%20SIGNED%20ER%20NO%209%20AS%20AMENDED.pdf",
  ],
  claims: ["Formulario oficial de reclamaciones", "https://complaints.cab.gov.ph/"],
};
const link = (key: keyof typeof rules) => (
  <a target="_blank" rel="noopener noreferrer" href={rules[key][1]}>
    {rules[key][0]}
  </a>
);
const prompt = ["", "Elige una opción"];

function entryPanel(values: Values, select: Select) {
  const { visit, passport: country, days } = values;
  const needsDays = visit === "tourism" && nationalities.includes(country);
  const regions =
    typeof Intl.DisplayNames === "function" ? new Intl.DisplayNames(["es"], { type: "region" }) : null;
  const passports = nationalities
    .map((code) => [code, regions?.of(code) || code])
    .sort((a, b) => a[1].localeCompare(b[1], "es"));
  return (
    <>
      {select("visit", "Tipo de viaje", [
        prompt,
        ["tourism", "Turismo de adulto con pasaporte ordinario extranjero"],
        ["domestic", "Desplazamiento dentro de Filipinas"],
        ["other", "Menor de edad, tránsito, otro motivo o documento especial"],
      ])}
      <div data-visit-fields="" hidden={visit !== "tourism"}>
        {select("passport", "Nacionalidad del pasaporte", [
          prompt,
          ...passports,
          ["other", "Otra nacionalidad o caso especial"],
        ])}
        <label data-stay="" hidden={!needsDays}>
          Días de estancia previstos
          <input name="days" type="number" min="1" step="1" inputMode="numeric" autoComplete="off" />
        </label>
      </div>
      <div role="status" data-result="">
        {entryResult(visit, country, Number(days), needsDays)}
      </div>
      <p>
        {link("visas")} · {link("arrival")}
      </p>
    </>
  );
}

function entryResult(visit: string, country: string, days: number, needsDays: boolean) {
  if (visit === "domestic")
    return "Este tramo transcurre dentro del país. Para revisar la estancia autorizada, consulta la fecha de admisión de tu entrada internacional.";
  if (visit === "other" || (visit === "tourism" && country === "other")) {
    return "Consulta en la política oficial la sección de tu nacionalidad, el documento y el motivo del viaje. Hay regímenes especiales con requisitos propios.";
  }
  if (!needsDays) return "";
  const limit = country === "BR" || country === "IL" ? 59 : 30;
  if (days < 1 || !Number.isSafeInteger(days)) {
    return "Indica la duración prevista en días completos.";
  }
  if (days > limit) {
    return (
      "La estancia prevista supera los " +
      limit +
      " días de la exención inicial publicada para este pasaporte. Consulta con el consulado qué visado o trámite corresponde a tus fechas."
    );
  }
  return (
    "La duración indicada entra en la exención inicial de hasta " +
    limit +
    " días. Comprueba que tu pasaporte siga vigente al menos seis meses después de la estancia prevista y que tengas un billete de regreso o de continuación. Inmigración determina la admisión a la llegada."
  );
}

function rightsPanel(values: Values, select: Select) {
  const { route, incident, originRule } = values;
  const covered = route === "domestic" || route === "out" || (route === "in-ph" && originRule === "lower");
  return (
    <>
      {select("route", "Trayecto y compañía que opera el vuelo", [
        prompt,
        ["domestic", "Nacional · operador filipino"],
        ["out", "Sale de Filipinas al extranjero"],
        ["in-ph", "Llega a Filipinas · operador filipino"],
        ["in-foreign", "Llega a Filipinas · operador extranjero"],
        ["other", "Otro trayecto o compañía sin confirmar"],
      ])}
      <div data-origin-rule="" hidden={route !== "in-ph"}>
        {select("originRule", "Compensación prevista en el país de salida", [
          ["unknown", "Pendiente de verificar con la autoridad de origen"],
          ["equivalent", "He confirmado que es similar o superior"],
          ["lower", "He confirmado que no existe una compensación similar o superior"],
        ])}
      </div>
      <div data-incidents="" hidden={!covered}>
        {select("incident", "Incidencia", [
          prompt,
          ["late", "Retraso en la terminal antes de despegar"],
          ["cancel", "Cancelación por la compañía"],
          ["denied", "Embarque denegado involuntariamente por sobreventa"],
          ["volunteer", "Cesión voluntaria de la plaza"],
        ])}
        <div data-delay="" hidden={!covered || incident !== "late"}>
          <label>
            Minutos desde la salida programada
            <input name="minutes" type="number" min="0" step="1" inputMode="numeric" autoComplete="off" />
          </label>
          {select("cause", "Causa del retraso", [
            ["unknown", "Pendiente de confirmar"],
            ["carrier", "Atribuible a la compañía"],
            ["other", "Ajena a la compañía"],
          ])}
        </div>
      </div>
      <div role="status" data-result="">
        {rightsResult(values, covered)}
      </div>
      <p>
        {link("rights")} · {link("law")}
      </p>
      <details>
        <summary>Preparar una reclamación</summary>
        <p>
          Reúne el billete, la hora programada, los avisos de la compañía y los justificantes de gastos. Anota qué
          alternativa te ofrecieron y cuándo.
        </p>
        <p>{link("claims")} · Contacto del organismo: apbr@cab.gov.ph</p>
      </details>
    </>
  );
}

function rightsResult({ route, originRule, incident, cause, minutes }: Values, covered: boolean) {
  if (route === "in-ph" && !covered)
    return originRule === "equivalent"
      ? "Con la protección similar o superior que indicas, la sección 3 remite al régimen del país de salida para la compensación de este vuelo."
      : "Compara las reglas del país de salida con su autoridad de transporte. La sección 3 toma en cuenta si allí existe una compensación similar o superior.";
  if (route === "in-foreign")
    return "Según la sección 3, la cobertura de los operadores extranjeros se refiere a salidas desde Filipinas. Comprueba las reglas del país de salida para este vuelo de llegada.";
  if (route === "other")
    return "Comprueba el origen del tramo y la compañía operadora en tu confirmación. La sección 3 del reglamento define los vuelos cubiertos.";
  if (!covered || !incident) return "";
  if (incident === "cancel")
    return "Pide el motivo y la hora del aviso por escrito. La sección 12 distingue las opciones de reembolso, nueva reserva y transporte alternativo según el preaviso y la causa. Si ya estabas en el aeropuerto, comprueba también la asistencia que corresponde.";
  if (incident === "volunteer")
    return "Pide por escrito las condiciones de la oferta antes de ceder tu plaza. La compensación por denegación involuntaria corresponde a un supuesto distinto.";
  if (incident === "denied") {
    const minimum = route === "domestic" ? "5.000 PHP" : "10.000 PHP";
    return (
      "Si facturaste a tiempo con una reserva confirmada y te denegaron el embarque por sobreventa contra tu voluntad, compara el valor total de la tarifa con " +
      minimum +
      ". La oferta que recoge la sección 11 toma el mayor de los dos importes. Conserva la confirmación y el motivo de la denegación."
    );
  }
  if (!minutes || Number(minutes) < 0 || !Number.isSafeInteger(Number(minutes)))
    return "Introduce los minutos de espera en la terminal desde la hora de salida programada.";
  if (Number(minutes) < 120)
    return "La asistencia de la sección 13.1 se activa a partir de dos horas de retraso en la terminal. Conserva los avisos de la compañía.";
  let answer =
    "Desde las dos horas, la sección 13.1 prevé comida o refrigerio, medios de comunicación y primeros auxilios si hacen falta.";
  if (Number(minutes) >= 240) {
    if (cause === "carrier") {
      answer +=
        " Al alcanzar cuatro horas por causa atribuible a la compañía, puedes acogerte a las opciones de cancelación. Si continúas en ese vuelo, la sección 13.2 prevé una compensación de al menos el valor del tramo.";
    } else if (cause === "other") {
      answer +=
        " La compensación de la sección 13.2 por cuatro horas de espera exige una causa atribuible a la compañía.";
    } else {
      answer +=
        " Para valorar las opciones adicionales de la sección 13.2 a partir de cuatro horas, pide a la compañía que documente la causa.";
    }
  }
  return answer;
}

type Values = Record<string, string>;
type Select = (name: string, label: string, pairs: string[][]) => React.ReactNode;
const initial = {
  minutes: "",
  days: "",
  visit: "",
  passport: "",
  route: "",
  incident: "",
  originRule: "unknown",
  cause: "unknown",
};
function Guide({ online }: { online: boolean }) {
  const [topic, setTopic] = useState(location.hash === "#compensacion" ? "rights" : "entry");
  const [answers, setAnswers] = useState<Values>(initial);
  const panel = useRef<HTMLElement>(null);
  const switchTopic = (value: string) => {
    setTopic(value);
    setAnswers(initial);
  };
  useEffect(() => {
    if (!online) return;
    const visit = () => {
      switchTopic(location.hash === "#compensacion" ? "rights" : "entry");
      panel.current?.focus();
    };
    addEventListener("hashchange", visit);
    return () => removeEventListener("hashchange", visit);
  }, [online]);
  const select: Select = (name, label, pairs) => (
    <div className="guide-field">
      <label htmlFor={"guide-" + name}>{label}</label>
      <select
        id={"guide-" + name}
        name={name}
        value={name === "topic" ? topic : answers[name]}
        onChange={(e) => {
          const value = e.target.value;
          if (name === "topic") {
            switchTopic(value);
            if (online) history.replaceState(history.state, "", value === "entry" ? "#visados" : "#compensacion");
          } else
            setAnswers({
              ...answers,
              [name]: value,
              ...(name === "route" && value !== "in-ph" ? { originRule: "unknown" } : {}),
            });
        }}
      >
        {pairs.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
    </div>
  );
  return (
    <>
      {select("topic", "Qué quieres consultar", [
        ["entry", "Entrada y visado"],
        ["rights", "Incidencia y compensación aérea"],
      ])}
      <section
        data-panel=""
        id={topic === "entry" ? "visados" : "compensacion"}
        tabIndex={-1}
        ref={panel}
        key={topic}
        onInput={(e) => {
          if (e.target instanceof HTMLInputElement) setAnswers({ ...answers, [e.target.name]: e.target.value });
        }}
      >
        {topic === "entry" ? entryPanel(answers, select) : rightsPanel(answers, select)}
      </section>
      <small>
        Fuentes consultadas el 3 de diciembre de 2026. Comprueba la edición vigente antes de viajar o reclamar.
      </small>
    </>
  );
}
for (const element of document.querySelectorAll("[data-passenger-guide]")) {
  createRoot(element).render(<Guide online={!!element.closest(".passenger-page")} />);
}
