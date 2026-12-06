const keyPrefix = "verger-activity-alerts-v1:";
const categories = ["consultations", "accessRequests"];

export function createActivityAlerts(storage, server, account) {
  const key = keyPrefix + JSON.stringify([server, account.organizationId, account.id]);
  let saved;
  try { saved = JSON.parse(storage.getItem(key)); } catch {}
  const state = Object.fromEntries(categories.map(kind => {
    const category = saved?.[kind];
    return [kind, {
      enabled: category?.enabled === true,
      known: Array.isArray(category?.known) ? category.known : null,
      unseen: Array.isArray(category?.unseen) ? category.unseen : [],
    }];
  }));
  function persist() {
    try { storage.setItem(key, JSON.stringify(state)); } catch {}
  }
  function toggle(kind, enabled) {
    if (state[kind].enabled === enabled) return;
    state[kind] = { enabled, known: null, unseen: [] };
    persist();
  }
  function observe(kind, items, viewing) {
    const category = state[kind];
    if (!category.enabled) return 0;
    const current = new Set(items.map(item => item.id));
    const known = new Set(category.known);
    const added = !viewing && category.known !== null ? [...current].filter(id => !known.has(id)) : [];
    const unseen = viewing ? [] : [...category.unseen.filter(id => current.has(id)), ...added];
    if (category.known === null || known.size !== current.size || [...current].some(id => !known.has(id)) ||
        unseen.length !== category.unseen.length || added.length) {
      category.known = [...current];
      category.unseen = unseen;
      persist();
    }
    return added.length;
  }
  function markSeen(kind) {
    if (!state[kind].unseen.length) return;
    state[kind].unseen = [];
    persist();
  }

  return { state, toggle, observe, markSeen };
}
