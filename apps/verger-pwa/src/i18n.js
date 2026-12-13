import en from "./i18n-en.js";

export const LANGUAGE_KEY = "verger-ui-language-v1";
const options = ["auto", "fr", "en"];
export function getLanguagePreference(storage = globalThis.localStorage) {
  try { const saved = storage?.getItem(LANGUAGE_KEY); return options.includes(saved) ? saved : "auto"; }
  catch { return "auto"; }
}
export function resolveLocale(preference, languages = globalThis.navigator?.languages || [globalThis.navigator?.language || "fr"]) {
  if (preference === "fr" || preference === "en") return preference;
  for (const language of languages) {
    const base = String(language).toLowerCase().split(/[-_]/)[0];
    if (base === "fr" || base === "en") return base;
  }
  return "en";
}
export function getLocale() {
  const preference = getLanguagePreference();
  return preference === "auto" && typeof document === "undefined" ? "fr" : resolveLocale(preference);
}
export function t(value, locale = getLocale()) {
  if (locale !== "en" || typeof value !== "string") return value;
  const key = value.trim();
  if (!Object.hasOwn(en, key)) return value;
  const index = value.indexOf(key);
  return value.slice(0, index) + en[key] + value.slice(index + key.length);
}
// Translate only trusted static template fragments. Never translate interpolated data,
// technical attributes, URLs, or persisted values. Markers never include user data.
const marker = /\uE000\d+\uE001/g;
function fragment(s, locale) {
  return s.split(/(\uE000\d+\uE001)/g).map(part => /^\uE000\d+\uE001$/.test(part) ? part : t(part, locale)).join("");
}
export function localizeMarkup(s, locale = getLocale()) {
  if (locale !== "en") return s;
  let cursor = 0, result = "";
  for (const tag of s.matchAll(/<\/?[A-Za-z][^>]*>/g)) {
    result += fragment(s.slice(cursor, tag.index), locale);
    result += tag[0].replace(/\b(aria-label|aria-description|placeholder|title|alt)="([^"]*)"/g,
      (_, name, value) => name + '="' + fragment(value, locale).replace(/"/g, "&quot;") + '"');
    cursor = tag.index + tag[0].length;
  }
  return result + fragment(s.slice(cursor), locale);
}
function interpolate(strings, values, useMarkup) {
  if (getLocale() === "fr") return strings.reduce((out, s, i) => out + s + (i < values.length ? String(values[i]) : ""), "");
  const skeleton = strings.reduce((out, s, i) => out + s + (i < values.length ? "\uE000" + i + "\uE001" : ""), "");
  const translated = useMarkup ? localizeMarkup(skeleton) : fragment(skeleton, "en");
  return translated.replace(marker, match => String(values[Number(match.slice(1, -1))]));
}
export const html = (strings, ...values) => interpolate(strings, values, true);
export const txt = (strings, ...values) => interpolate(strings, values, false);

export function initializeLanguage() {
  const locale = getLocale();
  document.documentElement.lang = locale;
  const loadingHeading = document.getElementById("org-name-header");
  if (loadingHeading) loadingHeading.textContent = t(loadingHeading.textContent, locale);
  for (const element of document.querySelectorAll("[data-i18n]")) element.textContent = t(element.textContent, locale);
  for (const element of document.querySelectorAll("[data-i18n-aria]")) {
    element.setAttribute("aria-label", t(element.getAttribute("aria-label"), locale));
  }
  const selector = document.getElementById("verger-language");
  if (!selector) return;
  selector.value = getLanguagePreference();
  selector.addEventListener("change", () => {
    const next = selector.value;
    if (!options.includes(next)) return;
    if (!globalThis.confirm(t("Changer la langue recharge l’application. Vous devrez peut-être vous reconnecter. Continuer ?"))) {
      selector.value = getLanguagePreference(); return;
    }
    try { globalThis.localStorage.setItem(LANGUAGE_KEY, next); }
    catch { selector.value = getLanguagePreference(); return; }
    try { globalThis.VergerNative?.setUiLanguage?.(next); } catch {}
    globalThis.location.reload();
  });
  try { globalThis.VergerNative?.setUiLanguage?.(getLanguagePreference()); } catch {}
}
