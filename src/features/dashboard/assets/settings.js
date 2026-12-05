"use strict";

// ───── Settings ─────
let draft, saved, modelLists = { claude: [], cursor: [], local: [] }, agentStatus = [];
const clone = (o) => JSON.parse(JSON.stringify(o));
const setIn = (obj, path, value) => {
  const keys = path.split("."); let o = obj;
  for (const k of keys.slice(0, -1)) o = o[k] ??= {};
  const last = keys[keys.length - 1];
  if (value === undefined || value === "") delete o[last]; else o[last] = value;
};
const num = (v) => v === "" ? undefined : Number(v);

const AGENTS = ["claude", "cursor", "local"], ROLES = ["plan", "code", "review"];
const DEFAULT_ROLES = { plan: ["claude", "cursor", "local"], code: ["cursor", "claude", "local"], review: ["claude", "cursor", "local"] };
function fillModels() {
  for (const id of AGENTS) $("models-" + id).innerHTML = (modelLists[id] || []).map((m) => '<option value="' + esc(m.id) + '">' + esc(m.label) + "</option>").join("");
}
const roleOrder = (role) => (draft.roles && draft.roles[role]) || DEFAULT_ROLES[role];
const agentOn = (id) => (draft.agents && draft.agents[id] && draft.agents[id].enabled) ?? id !== "local";
function renderAgents() {
  $("agents-list").innerHTML = AGENTS.map((id) => {
    const st = agentStatus.find((a) => a.id === id);
    const on = agentOn(id);
    const dot = !on ? "dot" : st && st.available ? "dot live" : "dot warn";
    const detail = !on ? "Turned off" : st ? st.detail : "Checking…";
    return '<div class="agent"><div class="row"><span class="' + dot + '"></span><strong>' + AGENT_LABELS[id] + '</strong><span class="spacer"></span><label class="check small"><input type="checkbox" data-agent-on="' + id + '"' + (on ? " checked" : "") + "> On</label></div>" +
      '<div class="small muted detail">' + esc(detail) + "</div></div>";
  }).join("");
  $("agents-list").querySelectorAll("[data-agent-on]").forEach((el) => (el.onchange = () => { setIn(draft, "agents." + el.dataset.agentOn + ".enabled", el.checked); renderAgents(); syncRaw(); }));
}
function renderJobs() {
  $("jobs-form").innerHTML = ROLES.map((role) => {
    const order = roleOrder(role);
    const opts = AGENTS.map((id) => '<option value="' + id + '"' + (order[0] === id ? " selected" : "") + ">" + AGENT_LABELS[id] + "</option>").join("");
    const then = order.slice(1).map((id) => AGENT_LABELS[id]).join(" → ");
    return "<tr><td><strong>" + ROLE_LABELS[role] + '</strong><div class="small muted">' + (role === "code" ? "writes code" : "reads only") + "</div></td>" +
      '<td><select data-role-first="' + role + '">' + opts + "</select>" + (then ? '<div class="small muted">then ' + esc(then) + "</div>" : "") + "</td>" +
      AGENTS.map((id) => '<td><input data-model-agent="' + id + '" data-model-role="' + role + '" list="models-' + id + '" value="' + esc((draft.agents && draft.agents[id] && draft.agents[id].models && draft.agents[id].models[role]) || "") + '" placeholder="default"></td>').join("") + "</tr>";
  }).join("");
  $("jobs-form").querySelectorAll("[data-role-first]").forEach((el) => (el.onchange = () => {
    const role = el.dataset.roleFirst;
    setIn(draft, "roles." + role, [el.value, ...roleOrder(role).filter((a) => a !== el.value)]);
    renderJobs(); syncRaw();
  }));
  $("jobs-form").querySelectorAll("[data-model-agent]").forEach((el) => el.addEventListener("input", () => {
    setIn(draft, "agents." + el.dataset.modelAgent + ".models." + el.dataset.modelRole, el.value.trim() || undefined); syncRaw();
  }));
}
async function loadAgents(refresh) {
  try {
    const r = await fetch(api("/api/agents" + (refresh ? "?refresh=1" : ""))).then((x) => x.json());
    agentStatus = r.agents || [];
    if (draft) renderAgents();
  } catch (e) { /* the list just stays "Checking…" */ }
}
$("agents-refresh").onclick = () => loadAgents(true);
$("local-test").onclick = async () => {
  const b = $("local-test"); b.disabled = true; $("local-msg").className = "small"; $("local-msg").textContent = "Asking the server for its models…";
  try {
    const l = (draft.agents && draft.agents.local) || {};
    const r = await send("/api/local/test", "POST", { baseUrl: l.baseUrl, apiKeyEnv: l.apiKeyEnv, allowRemote: l.allowRemote === true });
    if (r.ok) {
      modelLists.local = r.models.map((id) => ({ id, label: id })); fillModels();
      $("local-msg").className = "ok-msg"; $("local-msg").textContent = "✓ Connected. Models: " + (r.models.join(", ") || "none yet: pull one first");
    } else { $("local-msg").className = "issues"; $("local-msg").textContent = r.error; }
  } catch (e) { $("local-msg").className = "issues"; $("local-msg").textContent = e.message; }
  finally { b.disabled = false; }
};

const APP_FIELDS = [
  ["name", "Name", "Must match the App option on the board"],
  ["githubRepo", "GitHub repo", "owner/repo"],
  ["repoPath", "Local clone", "~/path/to/repo"],
  ["baseBranch", "Base branch", "main"],
  ["setupCommand", "Setup command", "Runs once in each fresh worktree, e.g. npm ci"],
  ["icon", "Icon", "Empty = logo found in the repo"],
];
function renderAppsForm() {
  $("apps-form").innerHTML = (draft.apps || []).map((a, i) =>
    '<div class="appcard" data-i="' + i + '"><div class="head">' + appLogo(a.name, "lg") + "<h3>" + esc(a.name || "New app") + '</h3><span class="spacer"></span><button class="danger" data-remove="' + i + '">Remove</button></div><div class="form">' +
    APP_FIELDS.map(([k, label, ph]) => '<label class="field"><span>' + label + '</span><input data-app="' + i + '" data-k="' + k + '" value="' + esc(a[k] ?? "") + '" placeholder="' + esc(ph) + '"></label>').join("") +
    '<label class="field wide"><span>Checks · one command per line, all must pass before a PR</span><textarea rows="3" data-app="' + i + '" data-k="checks">' + esc((a.checks || []).join("\n")) + "</textarea></label>" +
    '<label class="check"><input type="checkbox" data-app="' + i + '" data-k="createIssues"' + (a.createIssues !== false ? " checked" : "") + "> Create a GitHub issue for each task</label>" +
    '<label class="check"><input type="checkbox" data-app="' + i + '" data-k="draftPullRequests"' + (a.draftPullRequests !== false ? " checked" : "") + "> Open PRs as drafts</label>" +
    "</div></div>").join("") || '<div class="empty">No apps yet.</div>';
  $("apps-form").querySelectorAll("[data-app]").forEach((el) => {
    el.addEventListener(el.type === "checkbox" ? "change" : "input", () => {
      const a = draft.apps[+el.dataset.app], k = el.dataset.k;
      if (el.type === "checkbox") a[k] = el.checked;
      else if (k === "checks") a.checks = el.value.split("\n").map((s) => s.trim()).filter(Boolean);
      else if (el.value.trim() === "" && (k === "icon")) delete a[k];
      else a[k] = el.value;
      syncRaw();
    });
  });
  $("apps-form").querySelectorAll("[data-remove]").forEach((b) => (b.onclick = () => {
    if (!confirm("Remove " + (draft.apps[+b.dataset.remove].name || "this app") + " from nightshift? Its tasks stay in Notion.")) return;
    draft.apps.splice(+b.dataset.remove, 1); renderForm();
  }));
}

function renderForm() {
  const c = draft;
  renderAgents(); renderJobs();
  const l = c.agents?.local || {};
  $("l-url").value = l.baseUrl ?? ""; $("l-model").value = l.model ?? ""; $("l-key").value = l.apiKeyEnv ?? "";
  $("l-steps").value = l.maxSteps ?? 80; $("l-remote").checked = l.allowRemote === true;
  $("s-stop").value = Math.round((c.window?.stopAtUtilization ?? 1) * 100);
  $("s-max").value = c.window?.maxTasksPerWindow ?? "";
  $("s-hours").value = c.window?.hours ?? 5;
  $("s-fix").value = c.maxFixRounds ?? 2;
  $("s-ctime").value = c.agents?.claude?.timeoutMinutes ?? 30;
  $("s-xtime").value = c.agents?.cursor?.timeoutMinutes ?? 45;
  $("s-ltime").value = c.agents?.local?.timeoutMinutes ?? 60;
  $("n-desktop").checked = c.notify?.desktop !== false;
  $("n-ntfy").value = c.notify?.ntfyTopic ?? "";
  renderAppsForm(); syncRaw();
}
function syncRaw() { $("raw").value = JSON.stringify(draft, null, 2); markDirty(); }
function markDirty() {
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  $("save").disabled = !dirty;
  if (dirty) { $("save-msg").className = "small muted"; $("save-msg").textContent = "Unsaved changes. They apply from the next run."; }
}

const BIND = [
  ["l-url", "agents.local.baseUrl"], ["l-model", "agents.local.model"], ["l-key", "agents.local.apiKeyEnv"], ["l-steps", "agents.local.maxSteps", num],
  ["s-stop", "window.stopAtUtilization", (v) => v === "" ? undefined : Math.min(100, Math.max(1, Number(v))) / 100],
  ["s-max", "window.maxTasksPerWindow", num], ["s-hours", "window.hours", num], ["s-fix", "maxFixRounds", num],
  ["s-ctime", "agents.claude.timeoutMinutes", num], ["s-xtime", "agents.cursor.timeoutMinutes", num], ["s-ltime", "agents.local.timeoutMinutes", num],
  ["n-ntfy", "notify.ntfyTopic", (v) => v.trim() || undefined],
];
for (const [id, path, conv] of BIND) {
  $(id).addEventListener("input", () => {
    setIn(draft, path, conv ? conv($(id).value) : $(id).value.trim() || undefined);
    syncRaw();
  });
}
$("n-desktop").onchange = () => { setIn(draft, "notify.desktop", $("n-desktop").checked); syncRaw(); };
$("l-remote").onchange = () => { setIn(draft, "agents.local.allowRemote", $("l-remote").checked || undefined); syncRaw(); };
$("raw").addEventListener("input", () => { $("save-msg").className = "small muted"; $("save-msg").textContent = "Raw JSON edited: press “Apply JSON to the form”, or Save to save it as is."; $("save").disabled = false; });
$("raw-apply").onclick = () => {
  try { draft = JSON.parse($("raw").value); renderForm(); }
  catch (e) { $("save-msg").className = "issues"; $("save-msg").textContent = "Not valid JSON: " + e.message; }
};
$("app-add").onclick = () => {
  draft.apps = draft.apps || [];
  draft.apps.push({ name: "", repoPath: "", githubRepo: "", baseBranch: "main", setupCommand: "npm ci", checks: [], createIssues: true, draftPullRequests: true });
  renderForm();
  const cards = $("apps-form").querySelectorAll(".appcard"); cards[cards.length - 1]?.scrollIntoView({ behavior: "smooth", block: "center" });
};
$("revert").onclick = () => { draft = clone(saved); renderForm(); $("save-msg").textContent = "Changes discarded."; };
$("save").onclick = async () => {
  let body;
  try { body = JSON.parse($("raw").value); } catch (e) { $("save-msg").className = "issues"; $("save-msg").textContent = "Not valid JSON: " + e.message; return; }
  $("save").disabled = true; $("save-msg").className = "small muted"; $("save-msg").textContent = "Saving…";
  try {
    const r = await send("/api/config", "PUT", body);
    saved = clone(body); draft = clone(body); renderForm();
    $("save-msg").className = "ok-msg";
    $("save-msg").textContent = "✓ Saved. The next run uses these settings." + (r.addedAppOptions?.length ? " Added to the board's App field: " + r.addedAppOptions.join(", ") + "." : "");
    loadSummary(); loadBoard(true);
  } catch (e) {
    $("save").disabled = false; $("save-msg").className = "";
    $("save-msg").innerHTML = '<span class="issues">' + esc(e.message) + "</span>" + (e.issues ? '<ul class="issues">' + e.issues.map((i) => "<li>" + esc(i) + "</li>").join("") + "</ul>" : "");
  }
};
$("icons-sync").onclick = async () => {
  const b = $("icons-sync"); b.disabled = true; $("icons-msg").textContent = "Updating icons in Notion…";
  try {
    const r = await send("/api/icons/sync?force=1", "POST");
    $("icons-msg").textContent = "✓ Set the app icon on " + r.updated.length + " task page(s)." + r.skipped.map((s) => " " + s.app + ": " + s.why + ".").join("");
  } catch (e) { $("icons-msg").textContent = "Couldn't update icons: " + e.message; }
  finally { b.disabled = false; }
};
async function loadSettings() {
  try {
    const [cfg, models] = await Promise.all([fetch(api("/api/config")).then((x) => x.json()), fetch(api("/api/models")).then((x) => x.json())]);
    modelLists = { claude: [], cursor: [], local: [], ...(models.choices || {}) };
    fillModels();
    loadAgents(false);
    saved = cfg.raw; draft = clone(saved);
    $("config-path").textContent = cfg.path + " · secrets stay in .env and aren't shown here.";
    renderForm();
  } catch (e) { $("save-msg").textContent = "Couldn't load settings: " + e.message; }
}
window.addEventListener("beforeunload", (e) => { if (draft && JSON.stringify(draft) !== JSON.stringify(saved)) e.preventDefault(); });

function openSettings() { if (!draft) loadSettings(); }
