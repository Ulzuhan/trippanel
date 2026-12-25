import { useSyncExternalStore, type ReactNode } from "react";
import { Header } from "./Header";
import catalog from "./catalog.json";
import "./nav";

type Locale = keyof typeof catalog.langs;
type Key = keyof typeof catalog.labels.en;
const sprite = "/kc/icons-v1.svg?v=68144469";
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
function valid(value: string | null): value is Locale {
  return !!value && Object.hasOwn(catalog.langs, value);
}
function initial(): Locale {
  // The HTML, API messages and dates all use the server's validated preference.
  const fallback = document.documentElement.lang;
  return valid(fallback) ? fallback : "en";
}
let locale = initial();
function persist() {
  try { localStorage.setItem("kc-lang", locale); } catch { /* in memory only */ }
}
persist();
export function choose(code: string) {
  if (!valid(code)) return;
  locale = code;
  persist();
  // Preserve the editor, session, URL fragment and private document paths.
  if (location.pathname === "/" && !location.hash && !new URLSearchParams(location.search).has("viaje")) {
    const url = new URL(location.href);
    url.searchParams.set("lang", code);
    history.replaceState(history.state, "", url);
  }
  listeners.forEach(fn => fn());
}
export function useNavigation() {
  const lang = useSyncExternalStore(subscribe, () => locale);
  const text = (key: Key) => catalog.labels[lang][key];
  const labels = {
    menu: text("myAccount"), settings: text("settings"), account: text("myAccount"),
    tools: text("toolsLabel"), signOut: text("logoutLabel"), signingOut: text("leaving"),
  };
  return { lang, text, labels };
}
export function SignIn({ href = "/api/auth/login" }: { href?: string }) {
  const { text } = useNavigation();
  return <a className="kn-login" href={href} aria-label={text("loginLabel")}>
    <svg className="kn-icon" aria-hidden="true"><use href={sprite + "#user"} /></svg>
    <span>{text("loginLabel")}</span>
  </a>;
}

type Props = {
  current: string;
  brandHref?: string;
  brandLabel?: string;
  logo?: ReactNode;
  center?: ReactNode;
  onChoose?: (code:string)=>void;
  languageNote?: string;
  showSwitcher: boolean;
  signedIn: boolean;
  children: ReactNode;
};
export function ToolHeader({ current, brandHref="/", brandLabel, logo, center, languageNote, onChoose=choose, showSwitcher, signedIn, children }: Props) {
  const { lang, text } = useNavigation();
  const base = "https://kaicorplabs.com";
  const links = {
    labs: base + (lang === "en" ? "/" : "/" + lang + "/"),
    account: "https://account.kaicorplabs.com" + (signedIn ? "/" : "/entrar") + "?lang=" + lang,
    status: catalog.services.find(s => s.slug === "statusdrop")!.url + "/?lang=" + lang,
  };
  const entries = showSwitcher ? catalog.services.filter(s => s.in_switcher).map(s => ({
    ...s,
    href: current === s.slug ? "/" : s.app_path ? s.url + s.app_path + "?lang=" + lang : s.url + "/?" + (signedIn ? "sso=1&" : "") + "lang=" + lang,
    description: text((s.slug + ".desc") as Key),
  })) : [];
  const languages = Object.entries(catalog.langs).map(([code, name]) => {
    const url = new URL(location.pathname, location.origin);
    const step = new URLSearchParams(location.search).get("paso");
    if (location.pathname === "/demo" && step && /^[0-4]$/.test(step)) url.searchParams.set("paso", step);
    if (!location.hash) url.searchParams.set("lang", code);
    return { code, name, href: url.pathname + url.search };
  });
  return <Header current={current} name={catalog.services.find(s => s.slug === current)!.name}
    brandHref={brandHref} brandLabel={brandLabel} logo={logo} center={center} sprite={sprite} text={key => text(key as Key)} links={links}
    languageNote={languageNote ?? (lang === "en" || (current==="tabup" && lang==="es") ? undefined : text("fallback"))}
    language={lang} languages={languages} onLanguage={onChoose} entries={entries} actions={children} />;
}
