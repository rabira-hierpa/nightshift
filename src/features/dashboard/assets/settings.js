"use strict";

// ───── Settings ─────
let draft, saved, modelLists = { claude: [], cursor: [], codex: [], local: [] }, agentStatus = [];
let stOpenApp = 0, stObs = null, stNavIgnoreUntil = 0, stDrag = null;
const clone = (o) => JSON.parse(JSON.stringify(o));
const setIn = (obj, path, value) => {
  const keys = path.split("."); let o = obj;
  for (const k of keys.slice(0, -1)) o = o[k] ??= {};
  const last = keys[keys.length - 1];
  if (value === undefined || value === "") delete o[last]; else o[last] = value;
};
const num = (v) => v === "" ? undefined : Number(v);

const AGENTS = ["claude", "cursor", "codex", "local"], ROLES = ["plan", "code", "review"];
const DEFAULT_ROLES = { plan: ["claude", "cursor", "codex", "local"], code: ["cursor", "claude", "codex", "local"], review: ["claude", "cursor", "codex", "local"] };
const AGENT_SUB = {
  claude: "Uses your Claude subscription.",
  cursor: "Uses your Cursor plan.",
  codex: "Uses your ChatGPT plan.",
  local: "Runs on this computer. No usage limit.",
};
const AGENT_ICON = {
  claude: '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="2" fill="none" stroke="#c9cad0" stroke-width="1.2"></rect><path d="M4.5 6.5l2 1.5-2 1.5M8 10h3.5" fill="none" stroke="#c9cad0" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"></path></svg>',
  cursor: '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5l8.5 5.3-3.8.9-1.7 3.6z" fill="none" stroke="#c9cad0" stroke-width="1.2" stroke-linejoin="round"></path></svg>',
  codex: '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 5.5l2.5 2.5-2.5 2.5" fill="none" stroke="#c9cad0" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"></path><path d="M8.5 10.5H12.5" fill="none" stroke="#c9cad0" stroke-width="1.2" stroke-linecap="round"></path></svg>',
  local: '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><rect x="4" y="4" width="8" height="8" rx="1.5" fill="none" stroke="#c9cad0" stroke-width="1.2"></rect><path d="M6.5 2v2M9.5 2v2M6.5 12v2M9.5 12v2M2 6.5h2M2 9.5h2M12 6.5h2M12 9.5h2" stroke="#c9cad0" stroke-width="1.2" stroke-linecap="round"></path></svg>',
};
const CHEVRON_UP = '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M6.5 2L3.5 5l3 3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"></path></svg>';
const GRIP = '<svg width="8" height="12" viewBox="0 0 8 12" aria-hidden="true"><circle cx="2" cy="2" r="1" fill="currentColor"></circle><circle cx="6" cy="2" r="1" fill="currentColor"></circle><circle cx="2" cy="6" r="1" fill="currentColor"></circle><circle cx="6" cy="6" r="1" fill="currentColor"></circle><circle cx="2" cy="10" r="1" fill="currentColor"></circle><circle cx="6" cy="10" r="1" fill="currentColor"></circle></svg>';
const CHEVRON_DOWN = '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"></path></svg>';
const CHIP_X = '<svg width="9" height="9" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"></path></svg>';
const WARN_SVG = '<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.8l6.5 11.4H1.5z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"></path><path d="M8 6.2v3.3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"></path><circle cx="8" cy="11.4" r="0.8" fill="currentColor"></circle></svg>';

function fillModels() {
  for (const id of AGENTS) $("models-" + id).innerHTML = (modelLists[id] || []).map((m) => '<option value="' + esc(m.id) + '">' + esc(m.label) + "</option>").join("");
}
const roleOrder = (role) => (draft.roles && draft.roles[role]) || DEFAULT_ROLES[role];
const agentOn = (id) => (draft.agents && draft.agents[id] && draft.agents[id].enabled) ?? id !== "local";

function stAgentStatus(id, on, st) {
  if (!on) return { text: "Turned off", cls: "muted", sub: AGENT_SUB[id] };
  if (!st) return { text: "Checking…", cls: "muted", sub: AGENT_SUB[id] };
  if (id === "local") {
    if (st.available) return { text: "Server answering · " + (st.models?.length ?? 0) + " models", cls: "ok", sub: AGENT_SUB[id] };
    return { text: st.detail || "Not answering", cls: "bad", sub: AGENT_SUB[id] };
  }
  if (st.available) return { text: "Installed", cls: "ok", sub: st.detail || AGENT_SUB[id] };
  return { text: "Not found on PATH", cls: "bad", sub: AGENT_SUB[id] };
}

function renderAgents() {
  $("agents-list").innerHTML = AGENTS.map((id) => {
    const st = agentStatus.find((a) => a.id === id);
    const on = agentOn(id);
    const status = stAgentStatus(id, on, st);
    return '<div class="st-agent"><div class="st-agent-top"><span class="st-agent-ico" aria-hidden="true">' + AGENT_ICON[id] + '</span><strong>' + AGENT_LABELS[id] + '</strong>' +
      '<label class="st-switch"><input type="checkbox" role="switch" data-agent-on="' + id + '" aria-label="Use ' + AGENT_LABELS[id] + '"' + (on ? " checked" : "") + '><span class="st-knob" aria-hidden="true"></span></label></div>' +
      '<div class="st-agent-status ' + status.cls + '"><i aria-hidden="true"></i>' + esc(status.text) + "</div>" +
      '<div class="st-agent-sub">' + esc(status.sub) + "</div>" +
      '<button type="button" data-agent-check="' + id + '">Check again</button></div>';
  }).join("");
  $("agents-list").querySelectorAll("[data-agent-on]").forEach((el) => (el.onchange = () => {
    setIn(draft, "agents." + el.dataset.agentOn + ".enabled", el.checked);
    renderAgents(); renderJobs(); syncRaw();
  }));
  $("agents-list").querySelectorAll("[data-agent-check]").forEach((el) => (el.onclick = () => {
    const id = el.dataset.agentCheck;
    agentStatus = agentStatus.filter((a) => a.id !== id);
    renderAgents();
    loadAgents(true);
  }));
}

function stReorder(list, from, to) {
  const out = list.slice();
  if (from === to || from < 0 || to < 0 || from >= out.length || to >= out.length) return out;
  const [item] = out.splice(from, 1);
  out.splice(to, 0, item);
  return out;
}

function stDropIndex(rects, x, y) {
  let n = 0;
  for (const r of rects) {
    if (y > r.bottom || (y >= r.top && y <= r.bottom && x > (r.left + r.right) / 2)) n++;
  }
  return n;
}

function stOrderAnnouncement(roleLabel, labels) {
  return roleLabel + " order: " + labels.map((l, i) => (i + 1) + " " + l).join(", ") + ".";
}

function stMoveTo(role, from, to, focus) {
  const list = stReorder(roleOrder(role), from, to);
  setIn(draft, "roles." + role, list);
  renderJobs(); syncRaw();
  const live = $("jobs-live"); if (live) live.textContent = stOrderAnnouncement(ROLE_LABELS[role], list.map((id) => AGENT_LABELS[id]));
  if (focus) $("jobs-form").querySelector('[data-up-role="' + role + '"][data-up-i="' + Math.max(to, 1) + '"]')?.focus();
}

function renderJobs() {
  $("jobs-form").innerHTML = ROLES.map((role) => {
    const order = roleOrder(role);
    const first = order[0];
    const now = order.find((id) => agentOn(id) && agentStatus.find((a) => a.id === id)?.available);
    const nowLine = now
      ? '<div class="st-job-now ok">now: ' + esc(AGENT_LABELS[now]) + "</div>"
      : '<div class="st-job-now bad">no agent available</div>';
    const lis = order.map((id, i) => {
      const off = !agentOn(id);
      const st = agentStatus.find((a) => a.id === id);
      const missing = !off && st && !st.available;
      const dim = off || missing;
      return '<li data-i="' + i + '" class="' + (dim ? "st-ord-dim" : "") + (stDrag && stDrag.role === role && stDrag.from === i ? " st-dragging" : "") + '">' +
        '<span class="st-ord-grip" data-grip-role="' + role + '" data-grip-i="' + i + '" aria-hidden="true" title="Drag to reorder">' + GRIP + "</span>" +
        '<span class="st-ord-n">' + (i + 1) + "</span>" + esc(AGENT_LABELS[id]) +
        (off ? '<span class="st-ord-tag">· off</span>' : missing ? '<span class="st-ord-tag">· not available</span>' : "") +
        (i > 0 ? '<button type="button" data-up-role="' + role + '" data-up-i="' + i + '" aria-label="Move ' + AGENT_LABELS[id] + " earlier for " + ROLE_LABELS[role] + '">' + CHEVRON_UP + "</button>" : '<span class="st-ord-pad" aria-hidden="true"></span>') +
        "</li>";
    }).join("");
    const modelVal = (draft.agents && draft.agents[first] && draft.agents[first].models && draft.agents[first].models[role]) || "";
    return '<div class="st-job"><div class="st-job-name"><strong>' + ROLE_LABELS[role] + "</strong>" + nowLine + "</div>" +
      '<ol class="st-order" data-role="' + role + '" aria-label="' + ROLE_LABELS[role] + ': agents to try, in order">' + lis + "</ol>" +
      '<div class="st-job-model"><label class="st-sr" for="model-' + role + '">' + ROLE_LABELS[role] + ' model</label>' +
      '<input id="model-' + role + '" list="models-' + first + '" data-model-agent="' + first + '" data-model-role="' + role + '" value="' + esc(modelVal) + '" placeholder="' + esc(AGENT_LABELS[first]) + ' default"></div></div>';
  }).join("");
  $("jobs-form").querySelectorAll("[data-up-role]").forEach((el) => (el.onclick = () => stMoveTo(el.dataset.upRole, +el.dataset.upI, +el.dataset.upI - 1, true)));
  $("jobs-form").querySelectorAll("[data-model-agent]").forEach((el) => el.addEventListener("input", () => {
    setIn(draft, "agents." + el.dataset.modelAgent + ".models." + el.dataset.modelRole, el.value.trim() || undefined); syncRaw();
  }));
}

function stClearDrop() {
  $("jobs-form").querySelectorAll(".st-drop-before, .st-drop-after").forEach((el) => {
    el.classList.remove("st-drop-before", "st-drop-after");
  });
}

function stDragEnd() {
  stClearDrop();
  $("jobs-form").querySelector("li.st-dragging")?.classList.remove("st-dragging");
  $("jobs-form").classList.remove("st-reordering");
  stDrag = null;
}

$("jobs-form").addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  const g = e.target.closest("[data-grip-role]");
  if (!g) return;
  e.preventDefault();
  stDrag = { role: g.dataset.gripRole, from: +g.dataset.gripI, to: +g.dataset.gripI, pointerId: e.pointerId };
  try { g.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  g.closest("li")?.classList.add("st-dragging");
  $("jobs-form").classList.add("st-reordering");
});

window.addEventListener("pointermove", (e) => {
  if (!stDrag || e.pointerId !== stDrag.pointerId) return;
  const ol = $("jobs-form").querySelector('.st-order[data-role="' + stDrag.role + '"]');
  if (!ol) return;
  const others = [...ol.children].filter((li) => +li.dataset.i !== stDrag.from);
  stDrag.to = stDropIndex(others.map((li) => li.getBoundingClientRect()), e.clientX, e.clientY);
  stClearDrop();
  if (stDrag.to !== stDrag.from) {
    if (stDrag.to < others.length) others[stDrag.to].classList.add("st-drop-before");
    else if (others.length) others[others.length - 1].classList.add("st-drop-after");
  }
});

window.addEventListener("pointerup", (e) => {
  if (!stDrag || e.pointerId !== stDrag.pointerId) return;
  const { role, from, to } = stDrag;
  stDragEnd();
  if (to !== from) stMoveTo(role, from, to);
});

window.addEventListener("pointercancel", (e) => {
  if (!stDrag || e.pointerId !== stDrag.pointerId) return;
  stDragEnd();
});

window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && stDrag) stDragEnd();
});

async function loadAgents(refresh) {
  try {
    const r = await fetch(api("/api/agents" + (refresh ? "?refresh=1" : ""))).then((x) => x.json());
    agentStatus = r.agents || [];
    if (draft) { renderAgents(); renderJobs(); }
  } catch (e) { /* the list just stays "Checking…" */ }
}

$("local-test").onclick = async () => {
  const b = $("local-test"); b.disabled = true; $("local-msg").className = "st-status"; $("local-msg").textContent = "Asking the server for its models…";
  try {
    const l = (draft.agents && draft.agents.local) || {};
    const r = await send("/api/local/test", "POST", { baseUrl: l.baseUrl, apiKeyEnv: l.apiKeyEnv, allowRemote: l.allowRemote === true });
    if (r.ok) {
      modelLists.local = r.models.map((id) => ({ id, label: id })); fillModels();
      $("local-msg").className = "st-status ok"; $("local-msg").textContent = "Connected. Models: " + (r.models.join(", ") || "none yet: pull one first");
    } else { $("local-msg").className = "st-status bad"; $("local-msg").textContent = r.error; }
  } catch (e) { $("local-msg").className = "st-status bad"; $("local-msg").textContent = e.message; }
  finally { b.disabled = false; }
};

const APP_FIELDS = [
  ["name", "Name", "Must match the App option on the board"],
  ["repoPath", "Repository path", "~/path/to/repo"],
  ["githubRepo", "GitHub repo", "owner/repo"],
  ["baseBranch", "Base branch", "main"],
  ["setupCommand", "Setup command", "Runs once in each fresh worktree, e.g. npm ci"],
  ["icon", "Icon", "Empty = logo found in the repo"],
];

function renderAppsForm() {
  $("apps-form").innerHTML = (draft.apps || []).map((a, i) => {
    const open = stOpenApp === i;
    const checks = a.checks || [];
    const summary = (a.githubRepo || "no GitHub repo") + " · " + (a.baseBranch || "main") + " · " + checks.length + (checks.length === 1 ? " check" : " checks");
    const fields = APP_FIELDS.map(([k, label, ph]) =>
      '<div class="st-field"><label for="app' + i + "-" + k + '">' + label + '</label><input id="app' + i + "-" + k + '" data-app="' + i + '" data-k="' + k + '" value="' + esc(a[k] ?? "") + '" placeholder="' + esc(ph) + '"></div>'
    ).join("");
    const chips = checks.map((cmd, j) =>
      '<span class="st-chip">' + esc(cmd) + '<button type="button" data-check-rm="' + i + ":" + j + '" aria-label="Remove ' + esc(cmd) + '">' + CHIP_X + "</button></span>"
    ).join("");
    const body = open
      ? '<div class="st-app-body"><div class="st-grid">' + fields + "</div>" +
        '<div class="st-checks"><span class="st-checks-label">Check commands <span class="st-opt">run in order after each coding round</span></span>' +
        '<div class="st-chip-row" role="group">' + chips +
        '<label class="st-sr" for="app' + i + '-check-add">Add a check command</label>' +
        '<input class="st-chip-add" id="app' + i + '-check-add" data-check-add="' + i + '" placeholder="Add a check, press Enter">' +
        "</div></div>" +
        '<div class="st-app-toggles">' +
        '<label class="st-switch"><input type="checkbox" role="switch" data-app="' + i + '" data-k="createIssues"' + (a.createIssues !== false ? " checked" : "") + '><span class="st-knob" aria-hidden="true"></span>Create GitHub issues</label>' +
        '<label class="st-switch"><input type="checkbox" role="switch" data-app="' + i + '" data-k="draftPullRequests"' + (a.draftPullRequests !== false ? " checked" : "") + '><span class="st-knob" aria-hidden="true"></span>Draft pull requests</label>' +
        '<label class="st-switch"><input type="checkbox" role="switch" data-app="' + i + '" data-k="autoMerge"' + (a.autoMerge === true ? " checked" : "") + '><span class="st-knob" aria-hidden="true"></span>Auto-merge</label>' +
        '<p class="st-warn st-warn--critical">' + WARN_SVG + 'Lifts nightshift\'s never-merge rule for this app: once you mark a PR ready, GitHub squash-merges it when required checks and reviews pass.</p>' +
        '<button class="st-danger" type="button" data-remove="' + i + '">Remove ' + esc(a.name || "app") + "</button></div></div>"
      : "";
    return '<div class="st-app" data-i="' + i + '"><div class="st-app-head">' + appLogo(a.name, "lg") +
      '<div class="st-app-meta"><div class="st-app-title">' + esc(a.name || "New app") + '</div><div class="st-app-sum">' + esc(summary) + "</div></div>" +
      '<button type="button" aria-expanded="' + open + '" aria-label="Edit ' + esc(a.name || "app") + '" data-app-toggle="' + i + '">' + CHEVRON_DOWN + "</button></div>" + body + "</div>";
  }).join("") || '<div class="empty">No apps yet.</div>';

  $("apps-form").querySelectorAll("[data-app-toggle]").forEach((b) => (b.onclick = () => {
    const i = +b.dataset.appToggle;
    stOpenApp = stOpenApp === i ? -1 : i;
    renderAppsForm();
  }));
  $("apps-form").querySelectorAll("input[data-app]").forEach((el) => {
    el.addEventListener(el.type === "checkbox" ? "change" : "input", () => {
      const a = draft.apps[+el.dataset.app], k = el.dataset.k;
      if (el.type === "checkbox") a[k] = el.checked;
      else if (el.value.trim() === "" && k === "icon") delete a[k];
      else a[k] = el.value;
      if (k === "name") {
        const title = el.closest(".st-app")?.querySelector(".st-app-title");
        if (title) title.textContent = el.value.trim() || "New app";
      } else if (k === "githubRepo" || k === "baseBranch") {
        const card = el.closest(".st-app");
        const sum = card?.querySelector(".st-app-sum");
        if (sum) {
          const app = draft.apps[+el.dataset.app];
          const n = (app.checks || []).length;
          sum.textContent = (app.githubRepo || "no GitHub repo") + " · " + (app.baseBranch || "main") + " · " + n + (n === 1 ? " check" : " checks");
        }
      }
      syncRaw();
    });
  });
  $("apps-form").querySelectorAll("[data-check-rm]").forEach((b) => (b.onclick = () => {
    const [i, j] = b.dataset.checkRm.split(":").map(Number);
    draft.apps[i].checks.splice(j, 1);
    renderAppsForm(); syncRaw();
  }));
  $("apps-form").querySelectorAll("[data-check-add]").forEach((el) => {
    el.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      const i = +el.dataset.checkAdd;
      const v = el.value.trim();
      if (!v) return;
      const a = draft.apps[i];
      a.checks = a.checks || [];
      a.checks.push(v);
      renderAppsForm(); syncRaw();
      const again = $("apps-form").querySelector('[data-check-add="' + i + '"]');
      again?.focus();
    });
  });
  $("apps-form").querySelectorAll("[data-remove]").forEach((b) => (b.onclick = () => {
    if (!confirm("Remove " + (draft.apps[+b.dataset.remove].name || "this app") + " from nightshift? Its tasks stay in Notion.")) return;
    draft.apps.splice(+b.dataset.remove, 1);
    stOpenApp = -1;
    renderForm();
  }));
}

function renderForm() {
  const c = draft;
  renderAgents(); renderJobs();
  const l = c.agents?.local || {};
  $("l-url").value = l.baseUrl ?? ""; $("l-model").value = l.model ?? ""; $("l-key").value = l.apiKeyEnv ?? "";
  $("l-steps").value = l.maxSteps ?? 80; $("l-time").value = l.timeoutMinutes ?? 60;
  $("l-remote").checked = l.allowRemote === true;
  $("s-stop").value = Math.round((c.window?.stopAtUtilization ?? 1) * 100);
  $("s-max").value = c.window?.maxTasksPerWindow ?? "";
  $("s-hours").value = c.window?.hours ?? 5;
  $("s-fix").value = c.maxFixRounds ?? 2;
  $("s-follow").value = c.maxFollowUpRounds ?? 3;
  $("t-claude").value = c.agents?.claude?.timeoutMinutes ?? 30;
  $("t-cursor").value = c.agents?.cursor?.timeoutMinutes ?? 45;
  $("t-codex").value = c.agents?.codex?.timeoutMinutes ?? 45;
  $("t-local").value = c.agents?.local?.timeoutMinutes ?? 60;
  $("n-desktop").checked = c.notify?.desktop !== false;
  $("n-ntfy").value = c.notify?.ntfyTopic ?? "";
  renderAppsForm(); syncRaw();
}

function stRawGutter() {
  const text = $("raw").value;
  const lineCount = Math.max(1, text.split("\n").length);
  $("raw-gutter").textContent = Array.from({ length: lineCount }, (_, i) => String(i + 1)).join("\n");
  $("raw").rows = lineCount;
}

function stRawCheck() {
  const box = $("raw-box"), apply = $("raw-apply"), status = $("raw-status");
  try {
    JSON.parse($("raw").value);
    status.className = "st-status ok";
    status.textContent = "Valid JSON";
    box.classList.remove("bad");
    apply.disabled = false;
  } catch (e) {
    status.className = "st-status bad";
    status.textContent = "Not valid JSON: " + e.message;
    box.classList.add("bad");
    apply.disabled = true;
  }
}

function syncRaw() {
  $("raw").value = JSON.stringify(draft, null, 2);
  stRawGutter();
  stRawCheck();
  markDirty();
}

function markDirty() {
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  $("save").disabled = !dirty;
  $("revert").disabled = !dirty;
  const state = $("save-state");
  state.className = "st-state" + (dirty ? " dirty" : "");
  state.querySelector("span").textContent = dirty ? "Unsaved changes" : "All changes saved";
}

const BIND = [
  ["l-url", "agents.local.baseUrl"], ["l-model", "agents.local.model"], ["l-key", "agents.local.apiKeyEnv"], ["l-steps", "agents.local.maxSteps", num],
  ["l-time", "agents.local.timeoutMinutes", num],
  ["s-stop", "window.stopAtUtilization", (v) => v === "" ? undefined : Math.min(100, Math.max(1, Number(v))) / 100],
  ["s-max", "window.maxTasksPerWindow", num], ["s-hours", "window.hours", num], ["s-fix", "maxFixRounds", num],
  ["s-follow", "maxFollowUpRounds", (v) => v === "" ? undefined : Math.min(10, Math.max(0, Math.round(Number(v))))],
  ["t-claude", "agents.claude.timeoutMinutes", num], ["t-cursor", "agents.cursor.timeoutMinutes", num], ["t-codex", "agents.codex.timeoutMinutes", num], ["t-local", "agents.local.timeoutMinutes", num],
  ["n-ntfy", "notify.ntfyTopic", (v) => v.trim() || undefined],
];
for (const [id, path, conv] of BIND) {
  $(id).addEventListener("input", () => {
    const val = conv ? conv($(id).value) : $(id).value.trim() || undefined;
    setIn(draft, path, val);
    for (const [otherId, otherPath] of BIND) {
      if (otherPath === path && otherId !== id) $(otherId).value = $(id).value;
    }
    syncRaw();
  });
}
$("n-desktop").onchange = () => { setIn(draft, "notify.desktop", $("n-desktop").checked); syncRaw(); };
$("l-remote").onchange = () => { setIn(draft, "agents.local.allowRemote", $("l-remote").checked || undefined); syncRaw(); };
$("raw").addEventListener("input", () => {
  $("save-msg").className = "st-status";
  $("save-msg").textContent = "Raw JSON edited: press “Apply JSON to the form”, or Save to save it as is.";
  $("save").disabled = false;
  stRawGutter();
  stRawCheck();
});
$("raw-apply").onclick = () => {
  try { draft = JSON.parse($("raw").value); renderForm(); }
  catch (e) { $("raw-status").className = "st-status bad"; $("raw-status").textContent = "Not valid JSON: " + e.message; }
};
$("app-add").onclick = () => {
  draft.apps = draft.apps || [];
  draft.apps.push({ name: "", repoPath: "", githubRepo: "", baseBranch: "main", setupCommand: "npm ci", checks: [], createIssues: true, draftPullRequests: true, autoMerge: false });
  stOpenApp = draft.apps.length - 1;
  renderForm();
  const cards = $("apps-form").querySelectorAll(".st-app");
  cards[cards.length - 1]?.scrollIntoView({ behavior: stReduced() ? "auto" : "smooth", block: "center" });
};
$("revert").onclick = () => { draft = clone(saved); renderForm(); $("save-msg").className = "st-status"; $("save-msg").textContent = "Changes discarded."; };
$("save").onclick = async () => {
  let body;
  try { body = JSON.parse($("raw").value); } catch (e) { $("save-msg").className = "st-status bad"; $("save-msg").textContent = "Not valid JSON: " + e.message; return; }
  $("save").disabled = true; $("save-msg").className = "st-status"; $("save-msg").textContent = "Saving…";
  try {
    const r = await send("/api/config", "PUT", body);
    saved = clone(body); draft = clone(body); renderForm();
    $("save-msg").className = "st-status ok";
    $("save-msg").textContent = "Saved. The next run uses these settings." + (r.addedAppOptions?.length ? " Added to the board's App field: " + r.addedAppOptions.join(", ") + "." : "");
    loadSummary(); loadBoard(true);
  } catch (e) {
    $("save").disabled = false; $("save-msg").className = "st-status bad";
    const issuesHtml = e.issues ? '<ul class="st-issues">' + e.issues.map((i) => "<li>" + esc(i) + "</li>").join("") + "</ul>" : "";
    $("save-msg").innerHTML = esc(e.message) + issuesHtml;
    if (e.issues) {
      $("raw-status").className = "st-status bad";
      $("raw-status").innerHTML = issuesHtml;
    }
  }
};
$("icons-sync").onclick = async () => {
  const b = $("icons-sync"); b.disabled = true; $("icons-msg").textContent = "Updating icons in Notion…";
  try {
    const r = await send("/api/icons/sync?force=1", "POST");
    $("icons-msg").textContent = "Set the app icon on " + r.updated.length + " task page(s)." + r.skipped.map((s) => " " + s.app + ": " + s.why + ".").join("");
  } catch (e) { $("icons-msg").textContent = "Couldn't update icons: " + e.message; }
  finally { b.disabled = false; }
};

const stSections = ["agents", "local", "apps", "scheduling", "notifications", "advanced"];
const stReduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

function stSetActive(key) {
  const nav = $("st-nav");
  nav.querySelectorAll("a[data-sec]").forEach((a) => {
    const on = a.dataset.sec === key;
    a.classList.toggle("on", on);
    if (on) a.setAttribute("aria-current", "true");
    else a.removeAttribute("aria-current");
    if (on && matchMedia("(max-width: 900px)").matches) nav.scrollLeft = a.offsetLeft;
  });
}

function stGoTo(key, smooth) {
  $("set-" + key)?.scrollIntoView({ behavior: smooth && !stReduced() ? "smooth" : "auto", block: "start" });
  stSetActive(key);
}

function stFromHash() {
  const h = location.hash || "";
  if (!h.startsWith("#settings/")) return;
  const key = h.slice("#settings/".length);
  if (stSections.includes(key)) stGoTo(key, false);
}

function stEnsureObserver() {
  if (stObs) return;
  const visible = new Set();
  stObs = new IntersectionObserver((entries) => {
    if (Date.now() < stNavIgnoreUntil) return;
    for (const e of entries) {
      const key = e.target.id.replace(/^set-/, "");
      if (e.isIntersecting) visible.add(key); else visible.delete(key);
    }
    const first = stSections.find((k) => visible.has(k)) || "agents";
    stSetActive(first);
  }, { rootMargin: "-16px 0px -60% 0px" });
  for (const key of stSections) {
    const el = $("set-" + key);
    if (el) stObs.observe(el);
  }
}

$("st-nav").addEventListener("click", (e) => {
  const a = e.target.closest("a[data-sec]");
  if (!a) return;
  e.preventDefault();
  const key = a.dataset.sec;
  history.replaceState(null, "", "#settings/" + key);
  stNavIgnoreUntil = Date.now() + 600;
  stGoTo(key, true);
});

async function loadSettings() {
  try {
    const [cfg, models] = await Promise.all([fetch(api("/api/config")).then((x) => x.json()), fetch(api("/api/models")).then((x) => x.json())]);
    modelLists = { claude: [], cursor: [], codex: [], local: [], ...(models.choices || {}) };
    fillModels();
    loadAgents(false);
    saved = cfg.raw; draft = clone(saved);
    $("config-path").textContent = cfg.path + " · secrets stay in .env and aren't shown here.";
    renderForm();
    stEnsureObserver();
    stFromHash();
  } catch (e) { $("save-msg").className = "st-status bad"; $("save-msg").textContent = "Couldn't load settings: " + e.message; }
}
window.addEventListener("beforeunload", (e) => { if (draft && JSON.stringify(draft) !== JSON.stringify(saved)) e.preventDefault(); });

function openSettings() { if (!draft) loadSettings(); else stFromHash(); }
