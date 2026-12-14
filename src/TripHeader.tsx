import { createPortal } from "react-dom";
import { ToolHeader, choose, useNavigation } from "./suite/ToolHeader";
import { AccountMenu, type AccountState } from "./AccountMenu";
import { TripI18n } from "./i18n";
import { tripsUrl } from "./workspace";
import { languageUrl } from "./navigation";

const home = {
  es: ["inicio", "mis viajes", "Contenido en español"],
  en: ["home", "my trips", "Content in Spanish"],
  fr: ["accueil", "mes voyages", "Contenu en espagnol"],
  de: ["Startseite", "meine Reisen", "Inhalt auf Spanisch"],
};

function language(code: string) {
  choose(code);
  // TripPanel's ES/EN catalog and dates are initialized with the document.
  // Reuse the current history entry including its day, tab and itinerary mode.
  if ((code === "es" || code === "en") && code !== TripI18n.lang && !location.hash) {
    history.replaceState(history.state, "", languageUrl(code));
    location.reload();
  }
}

export function TripHeader({ account }: { account: AccountState }) {
  const { lang, text } = useNavigation();
  const list = !!(account.selected || account.list || account.trips.length);
  const note = lang === TripI18n.lang ? "" : TripI18n.lang === "es" ? home[lang][2] : text("fallback");
  const trips = home[lang][1].slice(0, 1).toUpperCase() + home[lang][1].slice(1);
  const tools = document.getElementById("tools");
  const picker = account.trips.length > 0 && (
      <select id="trip-select" aria-label={trips} title={trips}
        value={account.selected ?? ""} onChange={event => account.selectTrip(event.currentTarget.value)}>
        <option value="">{trips}</option>
        {account.trips.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
      </select>
  );
  return <ToolHeader current="trippanel" brandHref={list ? tripsUrl : "/"}
    logo={<span className="kn-badge" data-product="trippanel" aria-hidden="true" />}
    brandLabel={"TripPanel, " + home[lang][list ? 1 : 0]}
    showSwitcher={document.documentElement.dataset.house === "on"}
    languageNote={note} onChoose={language} signedIn={account.accountMode && account.signedIn}>
    {picker && (account.compact ?
      <span className="trip-picker"><svg className="kn-icon" aria-hidden="true"><use href="/kc/icons-v1.svg#trippanel" /></svg>{picker}</span> :
      tools && createPortal(picker, tools))}
    <AccountMenu {...account} />
  </ToolHeader>;
}
