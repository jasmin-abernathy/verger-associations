import { t, html, txt, localizeMarkup, getLocale, initializeLanguage } from "./i18n.js";
initializeLanguage();
import("./main.js").catch((error) => {
  console.error(t("Démarrage de Verger impossible"), error);
  const content = document.getElementById("content");
  if (content) {
    content.replaceChildren();
    const heading = document.createElement("h1");
    heading.textContent = t("Impossible d’ouvrir cet espace");
    const message = document.createElement("p");
    message.textContent = error?.message || t("Vérifiez le lien et réessayez.");
    content.append(heading, message);
  }
  document.getElementById("org-name-header").textContent = t("Ouverture interrompue");
});

