"use strict";

// ───── Board ─────
let appFilter = "";
function renderFilters() {
  const names = [...new Set([...apps.map((a) => a.name), ...boardTasks.map((t) => t.app).filter(Boolean)])];
  const n = (app) => boardTasks.filter((t) => !app || t.app === app).filter((t) => $("board-done").checked || t.status !== "Done").length;
  $("app-filters").innerHTML = ['<button class="fchip' + (appFilter ? "" : " on") + '" data-app="">All apps <span class="n">' + n("") + "</span></button>"]
    .concat(names.map((a) => '<button class="fchip' + (appFilter === a ? " on" : "") + '" data-app="' + esc(a) + '">' + appLogo(a) + esc(a) + ' <span class="n">' + n(a) + "</span></button>")).join("");
  $("app-filters").querySelectorAll(".fchip").forEach((b) => (b.onclick = () => { appFilter = b.dataset.app; renderBoard(); }));
}
function card(t) {
  const p = (t.priority || "").toLowerCase();
  return '<div class="tcard"><div class="top">' + appLogo(t.app) + '<span class="key">' + esc(t.key) + "</span>" + (t.priority ? '<span class="badge ' + p + '">' + esc(t.priority) + "</span>" : "") + (t.size ? '<span class="badge">' + esc(t.size) + "</span>" : "") +
    '<span class="spacer"></span><span class="muted small" title="Last edited ' + esc(fmtTime(t.updatedAt)) + '">' + ago(t.updatedAt) + "</span></div>" +
    '<a class="title" href="' + esc(t.url) + '" target="_blank" rel="noopener">' + esc(t.title) + "</a>" +
    (t.status === "Blocked" && t.blockedReason ? '<div class="reason" title="' + esc(t.blockedReason) + '">✕ ' + esc(t.blockedReason) + "</div>" : "") +
    (STARTABLE.includes(t.status) ? '<button class="start" data-start="' + esc(t.pageId) + '" data-key="' + esc(t.key) + '" title="Set to Ready and start a run with this task first">▶ Start now</button>' : "") +
    '<div class="meta">' + esc(t.app || "No app") + (t.pr ? ' · <a href="' + esc(t.pr) + '" target="_blank" rel="noopener">Pull request</a>' : "") + (t.lastRun ? " · ran " + ago(t.lastRun) : "") + "</div></div>";
}
function renderBoard() {
  renderFilters();
  const q = $("board-search").value.toLowerCase(), pri = $("board-priority").value, showDone = $("board-done").checked;
  const rows = boardTasks.filter((t) => (!appFilter || t.app === appFilter) && (!pri || t.priority === pri) && (!q || (t.key + " " + t.title).toLowerCase().includes(q)));
  const known = COLUMNS.map((c) => c.status);
  const cols = COLUMNS.filter((c) => showDone || c.status !== "Done").concat([...new Set(rows.map((t) => t.status).filter((s) => !known.includes(s)))].map((s) => ({ status: s, color: "--text-muted", icon: "○" })));
  const order = (a, b) => (a.priority || "P9").localeCompare(b.priority || "P9") || b.updatedAt.localeCompare(a.updatedAt);
  $("kanban").innerHTML = cols.map((c) => {
    const items = rows.filter((t) => t.status === c.status).sort(order);
    return '<div class="col"><div class="col-head"><span style="color:var(' + c.color + ')">' + c.icon + "</span>" + esc(c.status) + ' <span class="n">' + items.length + "</span></div>" + (items.length ? items.map(card).join("") : '<div class="empty small">Nothing here</div>') + "</div>";
  }).join("");
}
async function loadBoard(refresh) {
  try {
    const r = await fetch(api("/api/board" + (refresh ? "?refresh=1" : ""))).then((x) => x.json());
    boardTasks = r.tasks || [];
    boardMeta = r;
    renderBoard(); renderTiles(); renderApps();
    $("board-meta").textContent = (r.error ? "Notion error: " + r.error + " · " : "") + boardTasks.length + " tasks · fetched " + ago(r.fetchedAt) + " · refreshes every minute";
  } catch (e) { $("board-meta").textContent = "Couldn't load the board: " + e.message; }
}
$("kanban").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-start]");
  if (b) startRun(b.dataset.start, b.dataset.key, b);
});
$("board-search").oninput = renderBoard;
$("board-priority").onchange = renderBoard;
$("board-done").onchange = renderBoard;
$("board-refresh").onclick = () => loadBoard(true);
