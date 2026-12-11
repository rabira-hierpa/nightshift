"use strict";

// ───── Board ─────
const BOARD_DOTS = { Backlog: "#4a4c54", Ready: "var(--ok)", Planning: "var(--muted)", Coding: "var(--muted)", Verifying: "var(--muted)", Blocked: "var(--bad)", "In review": "var(--accent)", Done: "#4a4c54" };
const BOARD_PHASE_ROLE = { setup: "code", planning: "plan", coding: "code", checks: "code", fixing: "code", review: "review" };
const BOARD_STATUS_HASH = { "in-review": "In review", blocked: "Blocked" };
const MOVE_TARGETS = ["Backlog", "Ready", "Blocked", "In review", "Done"];
const COL_ORDER_KEY = "nightshift.board.columns";
const BOARD_COL_CAP = 8;
const expandedCols = new Set();
let boardStatuses = [], drag = null, boardRenderQueued = false, lastBoardLoad = 0, boardMoveGen = 0;
function boardStatusFilter(hash) {
  const [view, slug] = String(hash || "").slice(1).split("/");
  return view === "board" ? BOARD_STATUS_HASH[slug] || "" : "";
}
function boardColumnOrder(base, saved) {
  const s = (Array.isArray(saved) ? saved : []).filter((x) => base.includes(x));
  return s.concat(base.filter((x) => !s.includes(x)));
}
function boardColSlice(items, expanded, cap) {
  if (expanded || items.length <= cap) return { shown: items, hidden: 0 };
  return { shown: items.slice(0, cap), hidden: items.length - cap };
}
function boardEdgeSpeed(x, left, right, edge, max) {
  if (right - left <= edge * 2) return 0;
  if (x < left + edge) return -Math.ceil(max * Math.min(1, (left + edge - x) / edge));
  if (x > right - edge) return Math.ceil(max * Math.min(1, (x - (right - edge)) / edge));
  return 0;
}
function boardWaitsOn(t) {
  return (t.deps || []).filter((d) => !d.done).map((d) => d.key);
}
function savedColumnOrder() {
  try { return JSON.parse(localStorage.getItem(COL_ORDER_KEY) || "null"); } catch { return null; }
}
let appFilter = "", boardLoading = false;
let pending = null, suppressClick = false;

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

function boardBaseStatuses(rows) {
  const base = (boardStatuses.length ? boardStatuses.slice() : COLUMNS.map((c) => c.status));
  for (const s of rows.map((t) => t.status)) if (!base.includes(s)) base.push(s);
  return base;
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
  const waits = boardWaitsOn(t);
  const movable = !live && !IN_PROGRESS.includes(t.status);
  const grip = movable ? '<span class="bd-grip" aria-hidden="true" title="Drag to move">⋮⋮</span>' : "";
  const top = '<div class="bd-top">' + grip + boardLogo(t.app) + '<span class="bd-key">' + esc(t.key) + "</span>" +
    (t.priority ? '<span class="bd-prio' + (t.priority === "P1" ? " p1" : "") + '">' + esc(t.priority) + "</span>" : "") +
    (t.size ? '<span class="bd-size">' + esc(t.size) + "</span>" : "") +
    '<span class="bd-edited" title="Last edited ' + esc(fmtTime(t.updatedAt)) + '">edited ' + ago(t.updatedAt) + "</span></div>";
  const title = '<a class="bd-title" href="' + esc(t.url) + '" target="_blank" rel="noopener">' + esc(t.title) + "</a>";
  const liveRow = live ? '<div class="bd-live"><i aria-hidden="true"></i>' + esc(boardLiveText(live, summary.jobs, Date.now())) + "</div>" : "";
  const reason = !live && t.status === "Blocked" && t.blockedReason ? '<p class="bd-reason" title="' + esc(t.blockedReason) + '">' + esc(t.blockedReason) + "</p>" : "";
  const waitRow = waits.length ? '<p class="bd-waits" id="wt-' + esc(t.pageId) + '">waits on ' + esc(waits.join(", ")) + "</p>" : "";
  const ran = live ? "running now" : t.lastRun ? "ran " + ago(t.lastRun) : "not run yet";
  const meta = '<div class="bd-meta-row"><span>' + esc(t.app || "No app") + "</span>" +
    (t.pr ? '<a href="' + esc(t.pr) + '" target="_blank" rel="noopener">Pull request</a>' : "") +
    '<span class="bd-ran">' + ran + "</span></div>";
  const moveId = "mv-" + esc(t.pageId);
  const move = movable
    ? '<label class="bd-sr" for="' + moveId + '">Move ' + esc(t.key) + ' to</label><select class="bd-move" id="' + moveId + '" data-move="' + esc(t.pageId) + '"><option value="">Move to…</option>' +
      MOVE_TARGETS.filter((s) => s !== t.status).map((s) => '<option value="' + esc(s) + '">' + esc(s) + "</option>").join("") +
      "</select>"
    : "";
  let start = "";
  if (STARTABLE.includes(t.status) && !live) {
    const tip = waits.length
      ? "Waits on " + waits.join(", ") + ". Merge that pull request first."
      : "Set to Ready and start a run with this task first";
    const btn = '<button type="button" class="bd-start" data-start="' + esc(t.pageId) + '" data-key="' + esc(t.key) + '" aria-label="Start now: ' + esc(t.key) + '"' +
      (waits.length ? ' disabled aria-describedby="wt-' + esc(t.pageId) + '"' : "") +
      ' title="' + esc(tip) + '"><svg width="9" height="9" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 1.8v8.4c0 .5.5.8.9.5l6.3-4.2a.6.6 0 0 0 0-1L3.9 1.3c-.4-.3-.9 0-.9.5z" fill="#edbd86"></path></svg>Start now</button>';
    start = waits.length ? '<span class="bd-start-wrap" title="' + esc(tip) + '">' + btn + "</span>" : btn;
  }
  return '<article class="bd-card' + (live ? " live" : "") + (t.status === "Blocked" ? " blocked" : "") + '"' +
    ' data-page-id="' + esc(t.pageId) + '" data-status="' + esc(t.status) + '"' +
    (movable ? ' data-drag="1"' : "") + ">" + top + title + liveRow + reason + waitRow + meta + move + start + "</article>";
}

function renderBoard() {
  if (drag) { boardRenderQueued = true; return; }
  renderFilters();
  const q = $("board-search").value.toLowerCase(), pri = $("board-priority").value, showDone = $("board-done").checked;
  const only = boardStatusFilter(location.hash);
  const rows = boardTasks.filter((t) => (!appFilter || t.app === appFilter) && (!pri || t.priority === pri) && (!q || (t.key + " " + t.title).toLowerCase().includes(q)));
  const ordered = boardColumnOrder(boardBaseStatuses(rows), savedColumnOrder());
  const cols = ordered.filter((s) => (showDone || s !== "Done") && (!only || s === only)).map((s) => ({ status: s }));
  const order = (a, b) => (a.priority || "P9").localeCompare(b.priority || "P9") || b.updatedAt.localeCompare(a.updatedAt);
  const run = boardLiveRun();
  $("kanban").innerHTML = cols.map((c) => {
    const items = rows.filter((t) => t.status === c.status).sort(order);
    const { shown, hidden } = boardColSlice(items, expandedCols.has(c.status), BOARD_COL_CAP);
    const dot = BOARD_DOTS[c.status] || "var(--muted)";
    const drop = MOVE_TARGETS.includes(c.status) ? "1" : "0";
    let more = "";
    if (hidden > 0) more = '<button type="button" class="bd-more" data-more="' + esc(c.status) + '">Show ' + hidden + " more</button>";
    else if (expandedCols.has(c.status) && items.length > BOARD_COL_CAP) more = '<button type="button" class="bd-more" data-more="' + esc(c.status) + '" data-less="1">Show fewer</button>';
    const body = items.length ? shown.map((t) => card(t, run && t.key === run.key ? run : null)).join("") + more : '<p class="bd-empty">Nothing here</p>';
    return '<section class="bd-col' + (items.length ? "" : " empty") + '" data-status="' + esc(c.status) + '" data-drop="' + drop + '" aria-label="' + esc(c.status) + '"><div class="bd-col-head" data-col-drag title="Drag to reorder columns"><span class="bd-dot" style="background:' + dot + '"></span><h2>' + esc(c.status) + '</h2><span class="bd-n">' + items.length + "</span></div><div class=\"bd-col-body\">" + body + "</div></section>";
  }).join("");
  $("board-reset-cols").disabled = !savedColumnOrder();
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
  if (drag) return;
  const gen = boardMoveGen;
  boardLoading = true;
  renderBoardStatus();
  try {
    const r = await fetch(api("/api/board" + (refresh ? "?refresh=1" : ""))).then((x) => x.json());
    if (gen !== boardMoveGen) return;
    if (r.tasks) boardTasks = r.tasks;
    else if (!r.error) boardTasks = [];
    if (Array.isArray(r.statuses)) boardStatuses = r.statuses;
    const nl = $("board-notion");
    if (typeof r.notionUrl === "string" && /^https:\/\//.test(r.notionUrl)) {
      nl.href = r.notionUrl;
      nl.hidden = false;
    } else if (!r.error) nl.hidden = true;
    lastBoardLoad = Date.now();
    boardMeta = Object.assign({}, r, { fetchedAt: r.fetchedAt || boardMeta.fetchedAt });
    renderBoard();
    renderTiles();
    renderApps();
  } catch (e) {
    if (gen !== boardMoveGen) return;
    boardMeta = Object.assign({}, boardMeta, { error: "couldn't reach the dashboard server: " + e.message });
  } finally {
    boardLoading = false;
    renderBoardStatus();
  }
}

async function moveCard(pageId, status) {
  const t = boardTasks.find((x) => x.pageId === pageId);
  if (!t || t.status === status) return;
  const prev = { status: t.status, blockedReason: t.blockedReason };
  boardMoveGen++;
  t.status = status; if (status === "Ready") t.blockedReason = undefined;
  renderBoard();
  try {
    const r = await send("/api/task/status", "POST", { task: pageId, status });
    if (r.task) Object.assign(t, r.task);
    renderBoard();
    loadBoard(true);
  } catch (e) {
    Object.assign(t, prev); renderBoard();
    toast("Couldn't move <b>" + esc(t.key) + "</b> to " + esc(status) + ": " + esc(e.message), "error");
  }
}

function clearDropIndicators() {
  $("kanban").querySelectorAll(".bd-drop-ok, .bd-drop-no, .bd-col-before, .bd-col-after").forEach((el) => {
    el.classList.remove("bd-drop-ok", "bd-drop-no", "bd-col-before", "bd-col-after");
  });
}

function boardDragOver(x, y) {
  clearDropIndicators();
  const col = document.elementFromPoint(x, y)?.closest(".bd-col");
  if (!col) return;
  if (drag.mode === "card") {
    if (col.dataset.drop === "1" && col.dataset.status !== drag.el.dataset.status) col.classList.add("bd-drop-ok");
    else if (col.dataset.drop === "0") col.classList.add("bd-drop-no");
  } else if (drag.mode === "col" && col.dataset.status !== drag.id) {
    const mid = col.getBoundingClientRect().left + col.getBoundingClientRect().width / 2;
    col.classList.add(x < mid ? "bd-col-before" : "bd-col-after");
  }
}

function boardAutoScroll() {
  if (!drag) return;
  drag.raf = 0;
  const sc = $("board-scroll"), r = sc.getBoundingClientRect();
  const v = boardEdgeSpeed(drag.lastX, r.left, r.right, 56, 18);
  if (!v) return;
  const before = sc.scrollLeft;
  sc.scrollLeft += v;
  if (sc.scrollLeft !== before) boardDragOver(drag.lastX, drag.lastY);
  drag.raf = requestAnimationFrame(boardAutoScroll);
}

function cleanupDrag() {
  if (drag) {
    if (drag.raf) cancelAnimationFrame(drag.raf);
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
    drag.el.classList.remove("dragging");
    if (drag.ghost) drag.ghost.remove();
  }
  $("view-board").classList.remove("bd-dragging");
  clearDropIndicators();
  drag = null;
  pending = null;
  if (boardRenderQueued) {
    boardRenderQueued = false;
    renderBoard();
  }
}

$("kanban").addEventListener("click", (e) => {
  const m = e.target.closest("button[data-more]");
  if (m) {
    if (m.dataset.less) expandedCols.delete(m.dataset.more);
    else expandedCols.add(m.dataset.more);
    renderBoard();
    return;
  }
  const b = e.target.closest("button[data-start]");
  if (b) startRun(b.dataset.start, b.dataset.key, b);
});
$("kanban").addEventListener("change", (e) => {
  const s = e.target.closest("select[data-move]");
  if (s && s.value) moveCard(s.dataset.move, s.value);
});
$("kanban").addEventListener("click", (e) => {
  if (suppressClick) { e.preventDefault(); suppressClick = false; }
}, true);

$("kanban").addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  if (e.target.closest("a,button,select,input,label")) return;
  const cardEl = e.target.closest(".bd-card[data-drag]");
  const headEl = e.target.closest(".bd-col-head[data-col-drag]");
  if (cardEl) {
    if (e.pointerType === "touch" && !e.target.closest(".bd-grip")) return;
    pending = { mode: "card", el: cardEl, id: cardEl.dataset.pageId, x: e.clientX, y: e.clientY, pointerId: e.pointerId };
  } else if (headEl) {
    const col = headEl.closest(".bd-col");
    pending = { mode: "col", el: headEl, id: col.dataset.status, x: e.clientX, y: e.clientY, pointerId: e.pointerId };
  }
});

window.addEventListener("pointermove", (e) => {
  if (!pending && !drag) return;
  if (pending && !drag) {
    if (pending.pointerId !== e.pointerId) return;
    const dx = e.clientX - pending.x, dy = e.clientY - pending.y;
    if (Math.hypot(dx, dy) < 5) return;
    drag = pending;
    pending = null;
    try { drag.el.setPointerCapture(drag.pointerId); } catch { /* ignore */ }
    drag.el.classList.add("dragging");
    $("view-board").classList.add("bd-dragging");
    const ghost = drag.el.cloneNode(true);
    ghost.classList.add("bd-ghost");
    ghost.style.width = drag.el.getBoundingClientRect().width + "px";
    document.body.appendChild(ghost);
    drag.ghost = ghost;
  }
  if (!drag || drag.pointerId !== e.pointerId) return;
  const x = e.clientX, y = e.clientY;
  drag.ghost.style.transform = "translate(" + x + "px, " + y + "px) translate(-20px, -12px)";
  boardDragOver(x, y);
  drag.lastX = x; drag.lastY = y;
  if (!drag.raf) drag.raf = requestAnimationFrame(boardAutoScroll);
});

window.addEventListener("pointerup", (e) => {
  if (pending && pending.pointerId === e.pointerId) { pending = null; return; }
  if (!drag || drag.pointerId !== e.pointerId) return;
  const x = e.clientX, y = e.clientY;
  const col = document.elementFromPoint(x, y)?.closest(".bd-col");
  const mode = drag.mode;
  const id = drag.id;
  if (mode === "card" && col && col.classList.contains("bd-drop-ok")) {
    cleanupDrag();
    moveCard(id, col.dataset.status);
    return;
  }
  if (mode === "col" && col && (col.classList.contains("bd-col-before") || col.classList.contains("bd-col-after"))) {
    const before = col.classList.contains("bd-col-before");
    const target = col.dataset.status;
    const q = $("board-search").value.toLowerCase(), pri = $("board-priority").value;
    const rows = boardTasks.filter((t) => (!appFilter || t.app === appFilter) && (!pri || t.priority === pri) && (!q || (t.key + " " + t.title).toLowerCase().includes(q)));
    let full = boardColumnOrder(boardBaseStatuses(rows), savedColumnOrder()).filter((s) => s !== id);
    const i = full.indexOf(target);
    if (i >= 0) full.splice(before ? i : i + 1, 0, id);
    else full.push(id);
    localStorage.setItem(COL_ORDER_KEY, JSON.stringify(full));
    cleanupDrag();
    renderBoard();
    return;
  }
  cleanupDrag();
});

window.addEventListener("pointercancel", (e) => {
  if ((pending && pending.pointerId === e.pointerId) || (drag && drag.pointerId === e.pointerId)) cleanupDrag();
});

window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && (drag || pending)) cleanupDrag();
});

$("board-scroll").addEventListener("wheel", (e) => {
  if (!e.shiftKey || e.deltaX !== 0 || !e.deltaY) return;
  e.preventDefault();
  $("board-scroll").scrollLeft += e.deltaY;
}, { passive: false });
$("board-scroll").addEventListener("keydown", (e) => {
  if (e.target !== $("board-scroll")) return;
  if (e.key === "Home") { e.preventDefault(); $("board-scroll").scrollLeft = 0; }
  else if (e.key === "End") { e.preventDefault(); $("board-scroll").scrollLeft = $("board-scroll").scrollWidth; }
});

$("board-search").oninput = renderBoard;
$("board-priority").onchange = renderBoard;
$("board-done").onchange = renderBoard;
$("board-refresh").onclick = () => loadBoard(true);
$("board-retry").onclick = () => loadBoard(true);
$("board-reset-cols").onclick = () => { localStorage.removeItem(COL_ORDER_KEY); renderBoard(); };
window.addEventListener("hashchange", renderBoard);
window.addEventListener("focus", () => { if (Date.now() - lastBoardLoad > 5000 && !drag) loadBoard(true); });
document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - lastBoardLoad > 5000 && !drag) loadBoard(true); });
setInterval(renderBoard, 15000);
