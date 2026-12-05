"use strict";

// Textos de la interfaz en inglés. Clave: el texto en español tal como aparece en
// tr("…") o trn(…); valor: el mismo texto en inglés, con las mismas marcas {variable}.
// Entre las llaves tiene que ser JSON válido: lo lee tests/test_i18n.py.
const TripPanelEnglish = {
  "No se pudo completar la operación.": "The operation could not be completed."
};

if (typeof module !== "undefined") module.exports = TripPanelEnglish;
