import { useState } from "react";
import { tr } from "./i18n";
const search = (
  <a href="https://www.skyscanner.es/seguimiento-de-vuelos" target="_blank" rel="noopener noreferrer">
    {tr("Buscar en Skyscanner")}
  </a>
);
const alerts = (inbox: React.ReactNode) => (
  <details className="flight-alerts">
    <summary>{tr("Alertas de precio y asiento")}</summary>
    <p>
      <a href="https://www.google.com/travel/flights" target="_blank" rel="noopener noreferrer">
        {tr("Seguir el precio en Google Vuelos")}
      </a>
      . {tr("Busca la ruta y la fecha y activa el seguimiento para recibir correos.")}
    </p>
    <p>
      <a href="https://www.expertflyer.com/free-program" target="_blank" rel="noopener noreferrer">
        {tr("Buscar un asiento en ExpertFlyer")}
      </a>
      . {tr("Si hay plano para tu vuelo, el plan gratuito admite una alerta activa.")}
    </p>
    {inbox}
  </details>
);

const commercialNumber = /^([A-Z][A-Z0-9]|[0-9][A-Z])([0-9]{1,4})$/;

function validDay(day: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const time = new Date(day + "T12:00:00Z");
  return Number.isFinite(time.getTime()) && time.toISOString().slice(0, 10) === day;
}

function DatedActions({ number, day }: { number: string; day: string }) {
  const [copy, setCopy] = useState("");
  const flight = commercialNumber.exec(number);
  if (!flight || !validDay(day)) return <p>{tr("Elige la fecha de salida que figura en tu billete.")}</p>;
  const [year, month, d] = day.split("-");
  const dated =
    "https://www.flightstats.com/v2/flight-tracker/" +
    flight[1] +
    "/" +
    flight[2] +
    "?year=" +
    year +
    "&month=" +
    Number(month) +
    "&date=" +
    Number(d);
  return (
    <>
      <p>
        <a href={dated} target="_blank" rel="noopener noreferrer" data-public-flight="">
          {tr("Ver estado de esa fecha en FlightStats")}
        </a>
      </p>
      <button
        type="button"
        data-copy-flight=""
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(dated);
            setCopy("ok");
          } catch {
            setCopy("manual");
          }
        }}
      >
        {tr("Copiar enlace de este vuelo")}
      </button>
      <span role="status">
        {copy === "ok" ? (
          tr("Enlace público copiado.")
        ) : copy === "manual" ? (
          <input
            ref={(node) => {
              node?.select();
            }}
            readOnly
            aria-label={tr("Enlace público para copiar")}
            value={dated}
          />
        ) : null}
      </span>
    </>
  );
}

export function tracker(number: string, tripDay: string, originDay: string, canUseWallet = false) {
  return <Tracker {...{ number, tripDay, originDay, canUseWallet }} />;
}
function Tracker({
  number,
  tripDay,
  originDay,
  canUseWallet,
}: {
  number: string;
  tripDay: string;
  originDay: string;
  canUseWallet: boolean;
}) {
  const known = validDay(originDay);
  const initial = known ? originDay : validDay(tripDay) ? tripDay : "";
  const [day, setDay] = useState(initial);
  let content;
  if (commercialNumber.test(number || "")) {
    const history = "https://www.flightradar24.com/data/flights/" + number.toLowerCase();
    content = (
      <>
        <p>{tr("Vuelo {number}", { number })}</p>
        {known ? (
          ""
        ) : initial ? (
          <p>{tr("La fecha sugerida es la del viaje. Comprueba el día de salida en tu billete.")}</p>
        ) : (
          <p>{tr("Indica el día de salida que figura en tu billete para consultar esa operación.")}</p>
        )}
        <label>
          {tr("Fecha de salida en el aeropuerto de origen")}
          <input type="date" data-flight-date={number} value={day} onChange={(e) => setDay(e.target.value)} />
        </label>
        <div data-dated-actions="">
          <DatedActions key={day} {...{ number, day }} />
        </div>
        <p>
          <a href={history} target="_blank" rel="noopener noreferrer">
            {tr("Ver fechas en Flightradar24")}
          </a>{" "}
          · {search}
        </p>
      </>
    );
  } else {
    content = (
      <>
        <p>
          {tr(
            "Busca en tu billete el número de vuelo comercial, como 5J584. Si solo tienes el localizador, abre tu reserva en la aerolínea para encontrarlo."
          )}
        </p>
        {canUseWallet ? (
          <p>
            {tr("Si tienes un pase de embarque de Apple, abre Mi cartera para consultar el vuelo de tu pase.")}
          </p>
        ) : (
          ""
        )}
        <p>{search}</p>
      </>
    );
  }
  return (
    <details className="flight-status">
      <summary>{tr("Consultar puntualidad y retrasos")}</summary>
      {content}
    </details>
  );
}

export function render(
  number: string,
  tripDay: string,
  originDay: string,
  inbox: React.ReactNode = null,
  canUseWallet = false
) {
  return (
    <>
      {tracker(number, tripDay, originDay, canUseWallet)}
      {alerts(inbox)}
    </>
  );
}
