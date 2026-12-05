"use strict";

$("outcome-legend").innerHTML = OUTCOMES.map((o) => '<span><i style="background:var(' + o.color + ')"></i>' + o.icon + " " + o.label + "</span>").join("");

function tile(label, value, sub, extra) {
  return '<div class="card tile"><div class="label">' + label + '</div><div class="value">' + esc(value) + (extra || "") + '</div><div class="sub">' + sub + "</div></div>";
}
function renderTiles() {
  if (!summary) return;
  const { stats } = summary;
  const tp = stats.throughput, diff = tp.last7 - tp.prev7;
  const delta = '<span class="delta ' + (diff > 0 ? "up" : diff < 0 ? "down" : "flat") + '">' + (diff > 0 ? "▲ " + diff : diff < 0 ? "▼ " + -diff : "— 0") + "</span>";
  const by = (s) => boardTasks.filter((t) => t.status === s);
  const review = by("In review"), oldest = review.map((t) => t.updatedAt).sort()[0];
  const blocked = by("Blocked");
  const wip = boardTasks.filter((t) => IN_PROGRESS.includes(t.status)).length;
  $("tiles").innerHTML = [
    tile("PRs ready · 7 days", tp.last7, "vs " + tp.prev7 + " the week before", delta),
    tile("Success rate", pct(stats.successRate), "finished runs that opened a PR"),
    tile("First-pass rate", pct(stats.firstPassRate), "PRs with no fix round · " + (stats.avgFixRounds == null ? "—" : stats.avgFixRounds.toFixed(1)) + " fixes/run"),
    tile("Cycle time", fmtDur(stats.medianDurationMs), "median per run · p90 " + fmtDur(stats.p90DurationMs)),
    tile("Queue", by("Ready").length, wip + " in progress · " + by("Backlog").length + " in backlog"),
    tile("Awaiting your review", review.length, review.length ? "oldest " + ago(oldest) : "nothing waiting"),
    tile("Blocked", blocked.length, blocked.length ? '<a href="#board">see the board</a>' : "nothing stuck"),
  ].join("");
}

function meter(label, value, max, valueText, markerAt) {
  const p = Math.max(0, Math.min(1, max ? value / max : 0)) * 100;
  const marker = markerAt == null || markerAt >= 1 ? "" : '<span class="marker" style="left:calc(' + (markerAt * 100) + '% - 1px)" title="Stops starting tasks here"></span>';
  return '<div class="meter"><div class="row"><span>' + label + "</span><b>" + valueText + '</b></div><div class="track"><div class="fill" style="width:' + p + '%"></div>' + marker + "</div></div>";
}

function renderWindow(snap) {
  const w = snap.window;
  let html = "";
  if (!w) html = '<p class="muted">No window open. The next task that starts opens one.</p>';
  else {
    const left = new Date(w.endsAt) - Date.now();
    if (w.maxTasks) html += meter("Tasks this window", w.tasksStarted, w.maxTasks, w.tasksStarted + " / " + w.maxTasks);
    else html += '<div class="meter"><div class="row"><span>Tasks this window</span><b>' + w.tasksStarted + " · no cap</b></div></div>";
    const u = w.claudeUtilization;
    html += meter("Claude 5-hour usage", u ?? 0, 1, u == null ? "not reported yet" : Math.round(u * 100) + "%", w.stopAtUtilization);
    html += '<div class="small muted">Started ' + fmtTime(w.startedAt) + " · ends " + fmtTime(w.endsAt) + (left > 0 ? " (in " + fmtDur(left) + ")" : "") + " · " + (w.stopAtUtilization >= 1 ? "runs until Claude's limit" : "stops at " + Math.round(w.stopAtUtilization * 100) + "% usage") + "</div>";
  }
  const wk = snap.claudeWeekly;
  html += meter("Claude weekly usage", wk ? wk.utilization : 0, 1, wk ? Math.round(wk.utilization * 100) + "%" : "not reported yet", snap.weeklyMaxUtilization);
  if (wk && wk.resetsAt) html += '<div class="small muted">Weekly limit resets ' + fmtTime(wk.resetsAt) + " · " + (snap.weeklyMaxUtilization >= 1 ? "no reserve" : "new Claude jobs stop at " + Math.round(snap.weeklyMaxUtilization * 100) + "%") + "</div>";
  for (const p of snap.pauses) html += '<div class="pause">⏸ <b>' + esc(p.tool) + "</b> paused " + (p.until === "manual" ? "until you run <code>nightshift resume</code>" : "until " + fmtTime(p.until)) + "<br><span class=\"muted\">" + esc(p.reason) + "</span></div>";
  $("window").innerHTML = html;
}

function renderDays(days) {
  const wrap = $("days"), tip = wrap.querySelector(".tooltip");
  wrap.querySelectorAll("svg, .empty").forEach((n) => n.remove());
  const total = (d) => OUTCOMES.reduce((a, o) => a + d[o.field], 0);
  const maxV = Math.max(1, ...days.map(total));
  const W = Math.max(320, wrap.clientWidth || 600), H = 180, padL = 26, padB = 22, padT = 8;
  const plotW = W - padL, plotH = H - padB - padT, step = plotW / days.length, bw = Math.max(6, Math.min(28, step * 0.6));
  const y = (v) => padT + plotH - (v / maxV) * plotH;
  const ticks = maxV <= 4 ? Array.from({ length: maxV + 1 }, (_, i) => i) : [0, Math.round(maxV / 2), maxV];
  let s = '<svg width="' + W + '" height="' + H + '" role="img" aria-label="Task outcomes per day">';
  for (const t of ticks) s += '<line x1="' + padL + '" x2="' + W + '" y1="' + y(t) + '" y2="' + y(t) + '" stroke="' + css("--line") + '" stroke-width="1"/><text x="' + (padL - 8) + '" y="' + (y(t) + 4) + '" text-anchor="end">' + t + "</text>";
  days.forEach((d, i) => {
    const x = padL + i * step + (step - bw) / 2;
    let acc = 0;
    const segs = OUTCOMES.filter((o) => d[o.field] > 0);
    segs.forEach((o, j) => {
      const v = d[o.field];
      const top = y(acc + v), bottom = y(acc);
      const h = Math.max(1, bottom - top - (acc > 0 ? 2 : 0)); // 2px surface gap between stacked segments
      const isTop = j === segs.length - 1, r = isTop ? Math.min(4, h / 2) : 0;
      s += isTop
        ? '<path d="M' + x + "," + (top + h) + " V" + (top + r) + " Q" + x + "," + top + " " + (x + r) + "," + top + " H" + (x + bw - r) + " Q" + (x + bw) + "," + top + " " + (x + bw) + "," + (top + r) + " V" + (top + h) + ' Z" fill="' + css(o.color) + '"/>'
        : '<rect x="' + x + '" y="' + top + '" width="' + bw + '" height="' + h + '" fill="' + css(o.color) + '"/>';
      acc += v;
    });
    const label = d.day.slice(5).replace("-", "/");
    if (i % Math.ceil(days.length / 7) === 0 || i === days.length - 1) s += '<text x="' + (padL + i * step + step / 2) + '" y="' + (H - 6) + '" text-anchor="middle">' + label + "</text>";
    s += '<rect class="hit" data-i="' + i + '" x="' + (padL + i * step) + '" y="' + padT + '" width="' + step + '" height="' + plotH + '" fill="transparent"/>';
  });
  s += "</svg>";
  wrap.insertAdjacentHTML("beforeend", s);
  if (!days.some(total)) wrap.insertAdjacentHTML("beforeend", '<div class="empty">No finished runs in the last 14 days.</div>');
  wrap.querySelectorAll(".hit").forEach((el) => {
    el.addEventListener("mousemove", (e) => {
      const d = days[+el.dataset.i];
      tip.innerHTML = "<b>" + new Date(d.day + "T12:00").toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }) + "</b>" + OUTCOMES.map((o) => '<div><span style="color:var(' + o.color + ')">' + o.icon + "</span> " + o.label + ": " + d[o.field] + "</div>").join("");
      tip.style.display = "block";
      const rect = wrap.getBoundingClientRect();
      let left = e.clientX - rect.left + 12;
      if (left + 190 > rect.width) left = e.clientX - rect.left - 190;
      tip.style.left = left + "px"; tip.style.top = (e.clientY - rect.top - 10) + "px";
    });
    el.addEventListener("mouseleave", () => (tip.style.display = "none"));
  });
}

function bars(rows, fmt) {
  const maxV = Math.max(...rows.map((r) => r.value));
  return rows.map((r) => '<div class="meter" title="' + esc(r.title || "") + '"><div class="row"><span>' + r.label + "</span><b>" + fmt(r.value) + '</b></div><div class="track"><div class="fill" style="width:' + (r.value / maxV * 100) + '%"></div></div></div>').join("");
}
function renderReasons(reasons) {
  $("reasons").innerHTML = reasons.length ? bars(reasons.map((r) => ({ label: esc(r.kind), value: r.count, title: "e.g. " + r.example })), (v) => v + (v === 1 ? " run" : " runs")) : '<div class="empty">No failed runs. 🎉</div>';
}
function renderPhases(avg) {
  const names = { setup: "Setup", planning: "Plan", coding: "Code", checks: "Checks", review: "Review", fixing: "Fix rounds" };
  const rows = Object.keys(names).filter((k) => avg[k] != null);
  $("phases").innerHTML = rows.length ? bars(rows.map((k) => ({ label: names[k], value: avg[k] })), fmtDur) : '<div class="empty">No finished runs yet.</div>';
}

function renderApps() {
  if (!summary) return;
  const byApp = summary.stats.byApp;
  const names = [...new Set([...apps.map((a) => a.name), ...Object.keys(byApp)])];
  const count = (n, s) => boardTasks.filter((t) => t.app === n && (Array.isArray(s) ? s.includes(t.status) : t.status === s)).length;
  $("apps").innerHTML = '<table><thead><tr><th>App</th><th>Repo</th><th class="num">Queue</th><th class="num">In progress</th><th class="num">In review</th><th class="num">Blocked</th><th class="num">Runs</th><th class="num">PRs</th><th class="num">Failed</th><th class="num">Success</th><th class="num">Median time</th></tr></thead><tbody>' +
    names.map((n) => {
      const a = byApp[n] || { started: 0, ready: 0, needsYou: 0, failed: 0 }, cfg = apps.find((x) => x.name === n);
      const fin = a.ready + a.needsYou + a.failed;
      return "<tr><td>" + appLabel(n) + "</td><td>" + (cfg ? '<a href="https://github.com/' + esc(cfg.githubRepo) + '" target="_blank" rel="noopener">' + esc(cfg.githubRepo) + '</a> <span class="muted small">' + esc(cfg.baseBranch) + "</span>" : "—") +
        '</td><td class="num">' + count(n, "Ready") + '</td><td class="num">' + count(n, IN_PROGRESS) + '</td><td class="num">' + count(n, "In review") + '</td><td class="num">' + count(n, "Blocked") +
        '</td><td class="num">' + a.started + '</td><td class="num">' + a.ready + '</td><td class="num">' + a.failed + '</td><td class="num">' + (fin ? Math.round(a.ready / fin * 100) + "%" : "—") + '</td><td class="num">' + fmtDur(a.medianDurationMs) + "</td></tr>";
    }).join("") + "</tbody></table>";
}

function renderRuns(runs) {
  if (!runs.length) { $("runs").innerHTML = '<div class="empty">No runs logged yet.</div>'; return; }
  $("runs").innerHTML = '<table><thead><tr><th>Task</th><th>App</th><th>Result</th><th>Started</th><th class="num">Took</th><th class="num">Fixes</th><th>Detail</th></tr></thead><tbody>' +
    runs.slice(0, 50).map((r) => {
      const o = outcome(r.result);
      const detail = r.prUrl ? '<a href="' + esc(r.prUrl) + '" target="_blank" rel="noopener">Pull request</a>' : esc(r.result === "running" ? "now: " + (r.phase || "starting") : r.detail);
      return '<tr><td><span class="key">' + esc(r.key) + "</span> " + esc(r.title) + "</td><td>" + appLabel(r.app) + "</td><td>" + chip(o) + "</td><td>" + fmtTime(r.startedAt) + '</td><td class="num">' + fmtDur(r.durationMs ?? (Date.now() - new Date(r.startedAt))) + '</td><td class="num">' + r.fixRounds + '</td><td class="ellipsis" title="' + esc(r.detail) + '">' + detail + "</td></tr>";
    }).join("") + "</tbody></table>";
}

$("reset").onclick = async () => {
  if (!confirm("Reset the usage window and start a run now?\n\nTimed pauses are cleared. Paywall pauses still need `nightshift resume`. If Claude's limit hasn't really reset, the run stops at the limit again; no credits are ever bought.")) return;
  const btn = $("reset"), msg = $("reset-msg");
  btn.disabled = true; msg.textContent = "Resetting…";
  try {
    const r = await send("/api/reset", "POST");
    msg.textContent = "Window reset" + (r.released.length ? " · cleared pause: " + r.released.join(", ") : "") + (r.kept.length ? " · still paused: " + r.kept.join(", ") + " (needs nightshift resume)" : "") + (r.runStarted ? " · run started" : " · next scheduled run picks up tasks");
    loadSummary();
  } catch (e) { msg.textContent = "Reset failed: " + e.message; }
  finally { btn.disabled = false; }
};

function renderOverview() {
  const { snapshot, stats } = summary;
  renderTiles(); renderWindow(snapshot);
  if ($("view-overview").classList.contains("on")) renderDays(stats.days);
  renderReasons(stats.failureReasons); renderPhases(stats.avgPhaseMs); renderApps(); renderRuns(stats.runs);
}

// ───── Live log ─────
const logEl = $("log"), lines = [];
const IDLE = /Not starting:|No Ready tasks\./;
function lineHtml(raw) {
  const m = /^(\S+) (.*)$/.exec(raw) || [null, "", raw];
  const t = m[1] ? new Date(m[1]) : null;
  let msg = esc(m[2]);
  let cls = "";
  if (/failed|ENOENT|error|Couldn't/i.test(m[2])) cls = "bad";
  else if (/Ready for review/.test(m[2])) cls = "ok";
  else if (/Paused|Needs you|Stopping/.test(m[2])) cls = "warn";
  else if (IDLE.test(m[2])) cls = "quiet";
  msg = msg.replace(/\b(NS-\d+)\b/g, '<span class="k">$1</span>');
  return '<div class="' + cls + '"><span class="t">' + (t && !isNaN(t) ? t.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) + "  " : "") + "</span>" + msg + "</div>";
}
function renderLog() {
  const f = $("log-filter").value.toLowerCase(), quiet = $("log-quiet").checked;
  const shown = lines.filter((l) => (!f || l.toLowerCase().includes(f)) && !(quiet && IDLE.test(l)));
  logEl.innerHTML = shown.length ? shown.slice(-1000).map(lineHtml).join("") : '<div class="quiet">Nothing logged yet.</div>';
  if ($("log-follow").checked) logEl.scrollTop = logEl.scrollHeight;
}
$("log-filter").oninput = renderLog;
$("log-quiet").onchange = renderLog;
function connectLog() {
  const es = new EventSource(api("/api/logs"));
  es.onopen = () => setLogStream(true);
  es.onerror = () => setLogStream(false);
  es.addEventListener("backlog", (e) => { lines.length = 0; lines.push(...JSON.parse(e.data)); renderLog(); });
  es.addEventListener("lines", (e) => {
    lines.push(...JSON.parse(e.data));
    if (lines.length > 5000) lines.splice(0, lines.length - 5000);
    renderLog();
    loadSummary(); // a new log line can change the stats
  });
}

window.addEventListener("resize", () => summary && $("view-overview").classList.contains("on") && renderDays(summary.stats.days));
