import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { ToolHeader, choose, useNavigation } from "./suite/ToolHeader";
import { AccountMenu, type AccountState } from "./AccountMenu";
import { TripI18n } from "./i18n";
import { tripsUrl } from "./workspace";
import { languageUrl } from "./navigation";

const home = {
  es: ["inicio", "mis viajes"],
  en: ["home", "my trips"],
  fr: ["accueil", "mes voyages"],
  de: ["Startseite", "meine Reisen"],
};

function language(code: string) {
  choose(code);
  // TripPanel's catalog and dates are initialized with the document.
  // Reuse the current history entry including its day, tab and itinerary mode.
  if (code !== TripI18n.lang && Object.hasOwn(home, code)) {
    history.replaceState(history.state, "", languageUrl(code));
    location.reload();
  }
}

export function TripHeader({ account, tabs }: { account: AccountState; tabs?: ReactNode }) {
  const { lang } = useNavigation();
  const list = !!(account.selected || account.list || account.trips.length);
  const trips = home[lang][1].slice(0, 1).toUpperCase() + home[lang][1].slice(1);
  const tools = document.getElementById("tools");
  const picker = account.trips.length > 0 && (
    <select
      id="trip-select"
      aria-label={trips}
      title={trips}
      value={account.selected ?? ""}
      onChange={(event) => account.selectTrip(event.currentTarget.value)}
    >
      <option value="">{trips}</option>
      {account.trips.map((item) => (
        <option key={item.id} value={item.id}>
          {item.title}
        </option>
      ))}
    </select>
  );
  return (
    <ToolHeader
      current="trippanel"
      center={tabs}
      brandHref={list ? tripsUrl : "/"}
      logo={<span className="kn-badge" data-product="trippanel" aria-hidden="true" />}
      brandLabel={"TripPanel, " + home[lang][list ? 1 : 0]}
      showSwitcher={document.documentElement.dataset.house === "on"}
      languageNote=""
      onChoose={language}
      signedIn={account.accountMode && account.signedIn}
    >
      {picker &&
        (account.compact || tabs ? (
          <span className="trip-picker">
            <svg className="kn-icon" aria-hidden="true">
              <use href="/kc/icons-v1.svg#trippanel" />
            </svg>
            {picker}
          </span>
        ) : (
          tools && createPortal(picker, tools)
        ))}
      <AccountMenu {...account} compact={account.compact || !!tabs} />
    </ToolHeader>
  );
}
