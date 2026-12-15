import { createRoot } from "react-dom/client";
import { ToolHeader } from "./suite/ToolHeader";

// The public example needs the suite controls, but never opens a private workspace.
const root = document.getElementById("suite");
if (root) {
  const language = (code: string) => {
    const url = new URL(location.href);
    url.searchParams.set("lang", code);
    location.replace(url);
  };
  createRoot(root).render(
    <ToolHeader current="trippanel" languageNote="" signedIn={false}
      logo={<span className="kn-badge" data-product="trippanel" aria-hidden="true" />}
      showSwitcher={root.dataset.house === "true"} onChoose={language}>
      {null}
    </ToolHeader>
  );
}
