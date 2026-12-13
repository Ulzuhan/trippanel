"use strict";
const consent = document.querySelector("form");
consent.addEventListener("submit", async event => {
  event.preventDefault();
  const allow = event.submitter?.value;
  if (!allow || consent.inert) return;
  consent.inert = true;
  try {
    const response = await fetch(location.href, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ allow, confirm: consent.dataset.confirm, trip: consent.elements.trip?.value }),
    });
    const data = await response.json();
    if (!response.ok || !data.url) throw new Error();
    location.replace(data.url);
  } catch {
    consent.inert = false;
    document.querySelector('[role="alert"]').textContent = document.documentElement.lang === "en"
      ? "Could not connect. Reload to review your permissions."
      : "No se pudo conectar. Recarga para revisar los permisos.";
  }
});
