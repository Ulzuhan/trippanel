const TripFlightStatus = (() => {
  const search = '<a href="https://www.skyscanner.es/seguimiento-de-vuelos" target="_blank" rel="noopener noreferrer">Buscar en Skyscanner</a>';
  const alerts = '<details class="flight-alerts"><summary>Alertas de precio y asiento</summary>' +
    '<p><a href="https://www.google.com/travel/flights" target="_blank" rel="noopener noreferrer">Seguir el precio en Google Vuelos</a>. Busca la ruta y la fecha y activa el seguimiento para recibir correos.</p>' +
    '<p><a href="https://www.expertflyer.com/free-program" target="_blank" rel="noopener noreferrer">Buscar un asiento en ExpertFlyer</a>. Si hay plano para tu vuelo, el plan gratuito admite una alerta activa.</p>';

  function render(number, day, canImportAlerts = false) {
    const flight = /^([A-Z][A-Z0-9]|[0-9][A-Z])([0-9]{1,4})$/.exec(number || "");
    const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day || "");
    const time = date && new Date(day + "T12:00:00Z");
    let content;
    if (flight && date && Number.isFinite(time.getTime()) && time.toISOString().slice(0, 10) === day) {
      const [, year, month, d] = date;
      const dated = "https://www.flightstats.com/v2/flight-tracker/" + flight[1] + "/" + flight[2] +
        "?year=" + year + "&amp;month=" + Number(month) + "&amp;date=" + Number(d);
      const history = "https://www.flightradar24.com/data/flights/" + number.toLowerCase();
      const display = time.toLocaleDateString("es", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
      content = '<p>' + number + ' · Salida del ' + display + '</p><p><a data-public-flight href="' + dated +
        '" target="_blank" rel="noopener noreferrer">Ver estado de esa fecha en FlightStats</a></p><p><a href="' + history +
        '" target="_blank" rel="noopener noreferrer">Ver fechas en Flightradar24</a> · ' + search +
        '</p><button type="button" data-copy-flight>Copiar enlace de este vuelo</button><span role="status"></span>';
    } else {
      content = '<p>Busca en tu billete el número de vuelo comercial, como 5J584. Si solo tienes el localizador, abre tu reserva en la aerolínea para encontrarlo.</p><p>' + search + '</p>';
    }
    const inbox = canImportAlerts ? '<button type="button" data-action="mail">Guardar un correo de alerta</button>' : '';
    return '<details class="flight-status"><summary>Consultar puntualidad y retrasos</summary>' + content + '</details>' +
      alerts + inbox + '</details>';
  }

  document.addEventListener("click", async event => {
    const button = event.target.closest?.("[data-copy-flight]");
    if (!button) return;
    const panel = button.closest(".flight-status");
    const url = panel.querySelector("[data-public-flight]").href;
    const result = panel.querySelector('[role="status"]');
    try {
      await navigator.clipboard.writeText(url);
      result.textContent = " Enlace público copiado.";
    } catch {
      const input = document.createElement("input");
      input.readOnly = true;
      input.value = url;
      input.setAttribute("aria-label", "Enlace público para copiar");
      result.replaceChildren(input);
      input.select();
    }
  });
  return { render };
})();

for (const node of document.querySelectorAll("[data-flight-status]")) {
  node.innerHTML = TripFlightStatus.render(node.dataset.flightStatus, node.dataset.day);
}
