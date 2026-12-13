import { t, html, txt, localizeMarkup, getLocale } from "./i18n.js";
import { DECISION_METHODS } from "./domain.js";

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;",
  })[char]);
}
export function nl(value) { return escapeHtml(value).replace(/\n/g, "<br>"); }
export function formatDate(value) {
  if (!value) return t("Date à préciser");
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return match ? (getLocale() === "fr" ? `${match[3]}/${match[2]}/${match[1]}` : `${match[1]}-${match[2]}-${match[3]}`) : escapeHtml(value);
}
export function heading(title, text, eyebrow = "") {
  return `<header class="view-heading">${eyebrow ? `<p class="eyebrow">${escapeHtml(eyebrow)}</p>` : ""}<h1 tabindex="-1">${escapeHtml(title)}</h1>${text ? `<p>${escapeHtml(text)}</p>` : ""}</header>`;
}
export function empty(text) { return `<p class="empty">${escapeHtml(text)}</p>`; }
export function stat(value, label) { return `<div class="stat"><strong>${value}</strong><span>${escapeHtml(label)}</span></div>`; }
export function contributionLabel(type) {
  return ({ clarification: t("Clarification"), reaction: t("Réaction"), objection: t("Objection"), amendment: t("Amendement") })[type] || t("Contribution");
}
export function methodOptions(selected) {
  return Object.entries(DECISION_METHODS).map(([value, label]) => `<option value="${escapeHtml(value)}" ${selected === value ? "selected" : ""}>${escapeHtml(t(label))}</option>`).join("");
}
export function statusOptions(selected) {
  return [["draft",t("Brouillon")],["clarification",t("À clarifier")],["discussion",t("En discussion")],["objection",t("Objection à traiter")],["amendment",t("À amender")],["accepted",t("Adoptée")],["rejected",t("Rejetée")]]
    .map(([value,label]) => `<option value="${value}" ${selected === value ? "selected" : ""}>${label}</option>`).join("");
}
export function slug(value) {
  return String(value || "association").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "association";
}

