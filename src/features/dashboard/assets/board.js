"use strict";

// ───── Board ─────
const BOARD_DOTS = { Backlog: "#4a4c54", Ready: "var(--ok)", Planning: "var(--muted)", Coding: "var(--muted)", Verifying: "var(--muted)", Blocked: "var(--bad)", "In review": "var(--accent)", Done: "#4a4c54" };
const BOARD_PHASE_ROLE = { setup: "code", planning: "plan", coding: "code", checks: "code", fixing: "code", review: "review" };
const BOARD_STATUS_HASH = { "in-review": "In review", blocked: "Blocked" };
function boardStatusFilter(hash) {
  const [view, slug] = String(hash || "").slice(1).split("/");
  return view === "board" ? BOARD_STATUS_HASH[slug] || "" : "";
}
let appFilter = "", boardLoading = false;

function boardLogo(name) {
  if (apps.find((a) => a.name === name)?.icon) return appLogo(name);
  return '<span class="bd-mono" aria-hidden="true">' + esc((name || "?").charAt(0).toUpperCase()) + "</span>";
}

function boardLiveText(run, jobs, now) {
  const phase = run.phase || "starting";
  const job = (jobs || {})[BOARD_PHASE_ROLE[run.phase] || "code"];
  return phase + (job && AGENT_LABELS[job.agent] ? " with " + AGENT_LABELS[job.agent] : "") + " · " + fmtDur(now - new Date(run.startedAt).getTime());
}

function boardLiveRun() {
  return summary && summary.snapshot && summary.snapshot.runningPid ? (summary.stats.runs.find((r) => r.result === "running") || null) : null;
}

function renderFilters() {
  const names = [...new Set([...apps.map((a) => a.name), ...boardTasks.map((t) => t.app).filter(Boolean)])];
  const n = (app) => boardTasks.filter((t) => !app || t.app === app).filter((t) => $("board-done").checked || t.status !== "Done").length;
  const allIcon = '<span class="bd-allicon" aria-hidden="true"><svg width="12" height="12" viewBox="0 0 12 12"><rect x="1" y="1" width="4" height="4" rx="1" fill="#8a8b93"></rect><rect x="7" y="1" width="4" height="4" rx="1" fill="#8a8b93"></rect><rect x="1" y="7" width="4" height="4" rx="1" fill="#8a8b93"></rect><rect x="7" y="7" width="4" height="4" rx="1" fill="#8a8b93"></rect></svg></span>';
  $("app-filters").innerHTML = ['<button type="button" class="bd-chip" aria-pressed="' + (appFilter ? "false" : "true") + '" data-app="">' + allIcon + "All apps <span class=\"bd-n\">" + n("") + "</span></button>"]
    .concat(names.map((a) => '<button type="button" class="bd-chip" aria-pressed="' + (appFilter === a ? "true" : "false") + '" data-app="' + esc(a) + '">' + boardLogo(a) + esc(a) + ' <span class="bd-n">' + n(a) + "</span></button>")).join("");
  $("app-filters").querySelectorAll(".bd-chip").forEach((b) => (b.onclick = () => { appFilter = b.dataset.app; renderBoard(); }));
}

function card(t, live) {
  const top = '<div class="bd-top">' + boardLogo(t.app) + '<span class="bd-key">' + esc(t.key) + "</span>" +
    (t.priority ? '<span class="bd-prio' + (t.priority === "P1" ? " p1" : "") + '">' + esc(t.priority) + "</span>" : "") +
    (t.size ? '<span class="bd-size">' + esc(t.size) + "</span>" : "") +
    '<span class="bd-edited" title="Last edited ' + esc(fmtTime(t.updatedAt)) + '">edited ' + ago(t.updatedAt) + "</span></div>";
  const title = '<a class="bd-title" href="' + esc(t.url) + '" target="_blank" rel="noopener">' + esc(t.title) + "</a>";
  const liveRow = live ? '<div class="bd-live"><i aria-hidden="true"></i>' + esc(boardLiveText(live, summary.jobs, Date.now())) + "</div>" : "";
  const reason = !live && t.status === "Blocked" && t.blockedReason ? '<p class="bd-reason" title="' + esc(t.blockedReason) + '">' + esc(t.blockedReason) + "</p>" : "";
  const ran = live ? "running now" : t.lastRun ? "ran " + ago(t.lastRun) : "not run yet";
  const meta = '<div class="bd-meta-row"><span>' + esc(t.app || "No app") + "</span>" +
    (t.pr ? '<a href="' + esc(t.pr) + '" target="_blank" rel="noopener">Pull request</a>' : "") +
    '<span class="bd-ran">' + ran + "</span></div>";
  const start = STARTABLE.includes(t.status) && !live
    ? '<button type="button" class="bd-start" data-start="' + esc(t.pageId) + '" data-key="' + esc(t.key) + '" aria-label="Start now: ' + esc(t.key) + '" title="Set to Ready and start a run with this task first"><svg width="9" height="9" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 1.8v8.4c0 .5.5.8.9.5l6.3-4.2a.6.6 0 0 0 0-1L3.9 1.3c-.4-.3-.9 0-.9.5z" fill="#edbd86"></path></svg>Start now</button>'
    : "";
  return '<article class="bd-card' + (live ? " live" : "") + (t.status === "Blocked" ? " blocked" : "") + '">' + top + title + liveRow + reason + meta + start + "</article>";
}

function renderBoard() {
  renderFilters();
  const q = $("board-search").value.toLowerCase(), pri = $("board-priority").value, showDone = $("board-done").checked;
  const only = boardStatusFilter(location.hash);
  const rows = boardTasks.filter((t) => (!appFilter || t.app === appFilter) && (!pri || t.priority === pri) && (!q || (t.key + " " + t.title).toLowerCase().includes(q)));
  const known = COLUMNS.map((c) => c.status);
  const cols = COLUMNS.filter((c) => showDone || c.status !== "Done").concat([...new Set(rows.map((t) => t.status).filter((s) => !known.includes(s)))].map((s) => ({ status: s }))).filter((c) => !only || c.status === only);
  const order = (a, b) => (a.priority || "P9").localeCompare(b.priority || "P9") || b.updatedAt.localeCompare(a.updatedAt);
  const run = boardLiveRun();
  $("kanban").innerHTML = cols.map((c) => {
    const items = rows.filter((t) => t.status === c.status).sort(order);
    const dot = BOARD_DOTS[c.status] || "var(--muted)";
    const body = items.length ? items.map((t) => card(t, run && t.key === run.key ? run : null)).join("") : '<p class="bd-empty">Nothing here</p>';
    return '<section class="bd-col' + (items.length ? "" : " empty") + '" aria-label="' + esc(c.status) + '"><div class="bd-col-head"><span class="bd-dot" style="background:' + dot + '"></span><h2>' + esc(c.status) + '</h2><span class="bd-n">' + items.length + "</span></div><div class=\"bd-col-body\">" + body + "</div></section>";
  }).join("");
  renderBoardStatus();
}

function renderBoardStatus() {
  $("board-meta").textContent = boardLoading ? "fetching…" : boardTasks.length + " tasks · fetched " + ago(boardMeta.fetchedAt);
  $("board-meta").classList.toggle("bad", !!boardMeta.error);
  $("board-error").hidden = !boardMeta.error;
  if (boardMeta.error) {
    $("board-error-text").textContent = boardMeta.error + (boardMeta.fetchedAt ? " · showing the last copy from " + ago(boardMeta.fetchedAt) : " · nothing fetched yet");
  }
  $("board-refresh-label").textContent = boardLoading ? "Refreshing…" : "Refresh";
  $("board-refresh").disabled = boardLoading;
  $("board-retry").disabled = boardLoading;
}

async function loadBoard(refresh) {
  boardLoading = true;
  renderBoardStatus();
  try {
    const r = await fetch(api("/api/board" + (refresh ? "?refresh=1" : ""))).then((x) => x.json());
    if (r.tasks) boardTasks = r.tasks;
    else if (!r.error) boardTasks = [];
    boardMeta = Object.assign({}, r, { fetchedAt: r.fetchedAt || boardMeta.fetchedAt });
    renderBoard();
    renderTiles();
    renderApps();
  } catch (e) {
    boardMeta = Object.assign({}, boardMeta, { error: "couldn't reach the dashboard server: " + e.message });
  } finally {
    boardLoading = false;
    renderBoardStatus();
  }
}

$("kanban").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-start]");
  if (b) startRun(b.dataset.start, b.dataset.key, b);
});
$("board-search").oninput = renderBoard;
$("board-priority").onchange = renderBoard;
$("board-done").onchange = renderBoard;
$("board-refresh").onclick = () => loadBoard(true);
$("board-retry").onclick = () => loadBoard(true);
window.addEventListener("hashchange", renderBoard);
setInterval(renderBoard, 15000);
