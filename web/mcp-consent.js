"use strict";
const consent = document.querySelector("form");
const trip = consent.elements.trip;
const options = consent.querySelectorAll('input[name="scopes"]');
const errorBox = document.querySelector('[role="alert"]');
const en = document.documentElement.lang === "en";
function updatePermissions() {
  const allowed = trip.selectedOptions[0]?.dataset.allowed?.split(" ");
  for (const input of options) {
    input.disabled = Boolean(allowed && !allowed.includes(input.value));
    // Al cambiar de viaje, la persona vuelve a decidir los permisos de escritura.
    input.checked = input.value === "read" && !input.disabled;
  }
  errorBox.textContent = "";
}
if (trip) {
  trip.addEventListener("change", updatePermissions);
  updatePermissions();
}
consent.addEventListener("submit", async event => {
  event.preventDefault();
  const allow = event.submitter?.value;
  if (!allow || consent.inert) return;
  const scopes = new FormData(consent).getAll("scopes");
  if (allow === "yes" && !scopes.length) {
    errorBox.textContent = en ? "Choose a permission or decline access." : "Elige un permiso o deniega el acceso.";
    consent.querySelector('input[name="scopes"]:enabled')?.focus();
    return;
  }
  consent.inert = true;
  try {
    const response = await fetch(location.href, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ allow, scopes, confirm: consent.dataset.confirm, trip: trip?.value }),
    });
    const data = await response.json();
    if (!response.ok || !data.url) throw new Error();
    location.replace(data.url);
  } catch {
    consent.inert = false;
    errorBox.textContent = en
      ? "Could not connect. Reload to review your permissions."
      : "No se pudo conectar. Recarga para revisar los permisos.";
  }
});
