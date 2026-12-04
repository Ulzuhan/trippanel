const TripFlightStatus = (() => {
  const search = '<a href="https://www.skyscanner.es/seguimiento-de-vuelos" target="_blank" rel="noopener noreferrer">Buscar en Skyscanner</a>';
  const alerts = '<details class="flight-alerts"><summary>Alertas de precio y asiento</summary>' +
    '<p><a href="https://www.google.com/travel/flights" target="_blank" rel="noopener noreferrer">Seguir el precio en Google Vuelos</a>. Busca la ruta y la fecha y activa el seguimiento para recibir correos.</p>' +
    '<p><a href="https://www.expertflyer.com/free-program" target="_blank" rel="noopener noreferrer">Buscar un asiento en ExpertFlyer</a>. Si hay plano para tu vuelo, el plan gratuito admite una alerta activa.</p>';

  const commercialNumber = /^([A-Z][A-Z0-9]|[0-9][A-Z])([0-9]{1,4})$/;

  function validDay(day) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
    const time = new Date(day + "T12:00:00Z");
    return Number.isFinite(time.getTime()) && time.toISOString().slice(0, 10) === day;
  }

  function datedActions(number, day) {
    const flight = commercialNumber.exec(number);
    if (!flight || !validDay(day)) return "<p>Elige la fecha de salida que figura en tu billete.</p>";
    const [year, month, d] = day.split("-");
    const dated = "https://www.flightstats.com/v2/flight-tracker/" + flight[1] + "/" + flight[2] +
      "?year=" + year + "&amp;month=" + Number(month) + "&amp;date=" + Number(d);
    return '<p><a data-public-flight href="' + dated +
      '" target="_blank" rel="noopener noreferrer">Ver estado de esa fecha en FlightStats</a></p>' +
      '<button type="button" data-copy-flight>Copiar enlace de este vuelo</button><span role="status"></span>';
  }

  function tracker(number, tripDay, originDay, canUseWallet = false) {
    let content;
    if (commercialNumber.test(number || "")) {
      const known = validDay(originDay);
      const day = known ? originDay : validDay(tripDay) ? tripDay : "";
      const history = "https://www.flightradar24.com/data/flights/" + number.toLowerCase();
      content = '<p>Vuelo ' + number + '</p>' +
        (known ? '' : day ? '<p>La fecha sugerida es la del viaje. Comprueba el día de salida en tu billete.</p>' :
          '<p>Indica el día de salida que figura en tu billete para consultar esa operación.</p>') +
        '<label>Fecha de salida en el aeropuerto de origen<input type="date" data-flight-date="' + number +
        '" value="' + day + '"></label><div data-dated-actions>' + datedActions(number, day) + '</div><p><a href="' +
        history + '" target="_blank" rel="noopener noreferrer">Ver fechas en Flightradar24</a> · ' + search + '</p>';
    } else {
      content = '<p>Busca en tu billete el número de vuelo comercial, como 5J584. Si solo tienes el localizador, abre tu reserva en la aerolínea para encontrarlo.</p>' +
        (canUseWallet ? '<p>Si tienes un pase de embarque de Apple, abre Mi cartera para consultar el vuelo de tu pase.</p>' : '') +
        '<p>' + search + '</p>';
    }
    return '<details class="flight-status"><summary>Consultar puntualidad y retrasos</summary>' + content + '</details>';
  }

  function render(number, tripDay, originDay, canImportAlerts = false, canUseWallet = false) {
    const inbox = canImportAlerts ? '<button type="button" data-action="mail">Guardar un correo de alerta</button>' : '';
    return tracker(number, tripDay, originDay, canUseWallet) + alerts + inbox + '</details>';
  }

  document.addEventListener("input", event => {
    const input = event.target;
    if (input.matches?.("[data-flight-date]")) {
      input.closest(".flight-status").querySelector("[data-dated-actions]").innerHTML =
        datedActions(input.dataset.flightDate, input.value);
    }
  });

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
  return { render, tracker };
})();

for (const node of document.querySelectorAll("[data-flight-status]")) {
  node.innerHTML = TripFlightStatus.render(node.dataset.flightStatus, node.dataset.day, node.dataset.originDay);
}
