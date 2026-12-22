"use strict";

function ovTile({ label, value, unit, sub, subCls, href, attn }) {
  const tag = href ? "a" : "div";
  const attrs = ' class="ov-tile' + (attn ? " attn" : "") + '"' + (href ? ' href="' + href + '"' : "");
  return "<" + tag + attrs + '><span class="ov-tile-label">' + label + '</span><span class="ov-tile-value">' + esc(value) + (unit ? "<small> " + esc(unit) + "</small>" : "") + '</span><span class="ov-tile-sub' + (subCls ? " " + subCls : "") + '">' + sub + "</span></" + tag + ">";
}

function ovGreeting(hour, drafts, blocked) {
  const hello = hour >= 5 && hour < 12 ? "Good morning." : hour >= 12 && hour < 18 ? "Good afternoon." : "Good evening.";
  const parts = [];
  if (drafts > 0) parts.push({ hash: "#board/in-review", text: drafts + (drafts === 1 ? " draft PR is" : " draft PRs are") + " waiting for you" });
  if (blocked > 0) parts.push({ hash: "#board/blocked", text: blocked + (blocked === 1 ? " task is" : " tasks are") + " blocked" });
  const text = hello + " " + (parts.length ? parts.map((p) => p.text).join(", ") + "." : "Nothing needs you.");
  return { hello, parts, text };
}

function ovNightSpan(runs, now) {
  const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 18, 0, 0, 0).getTime();
  const starts = runs.map((r) => r.startedAt).filter((s) => new Date(s).getTime() >= cutoff).sort();
  return { count: starts.length, first: starts[0] || null, last: starts[starts.length - 1] || null };
}

function renderGreeting() {
  if (!summary) return;
  const now = new Date();
  const n = ovNightSpan(summary.stats.runs, now);
  const date = now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
  $("ov-dateline").textContent = date + (n.count ? " · last night " + clock(n.first) + " → " + clock(n.last) + " · " + n.count + " run" + (n.count === 1 ? "" : "s") : " · no runs last night");
  const drafts = boardTasks.filter((t) => t.status === "In review" && t.pr).length;
  const blocked = boardTasks.filter((t) => t.status === "Blocked").length;
  const g = ovGreeting(now.getHours(), drafts, blocked);
  $("ov-hello").innerHTML = esc(g.hello) + " " + (g.parts.length ? g.parts.map((p) => '<a href="' + p.hash + '">' + esc(p.text) + "</a>").join(", ") + "." : "Nothing needs you.");
}

function renderTiles() {
  if (!summary) return;
  const { stats } = summary;
  const tp = stats.throughput, diff = tp.last7 - tp.prev7;
  const deltaSub = diff > 0 ? "+" + diff + " vs the week before" : diff < 0 ? "−" + -diff + " vs the week before" : "same as the week before";
  const deltaCls = diff > 0 ? "up" : diff < 0 ? "down" : "";
  const by = (s) => boardTasks.filter((t) => t.status === s);
  const review = by("In review"), oldest = review.map((t) => t.updatedAt).sort()[0];
  const blocked = by("Blocked");
  const wip = boardTasks.filter((t) => IN_PROGRESS.includes(t.status)).length;
  const fixes = stats.avgFixRounds == null ? "—" : stats.avgFixRounds.toFixed(1);
  $("tiles").innerHTML = [
    ovTile({ label: "PRs ready · 7 days", value: tp.last7, sub: deltaSub, subCls: deltaCls }),
    ovTile({ label: "Success rate", value: pct(stats.successRate), sub: "runs that ended in a PR" }),
    ovTile({ label: "First-pass rate", value: pct(stats.firstPassRate), sub: "PRs with no fix round · " + fixes + " fixes/run" }),
    ovTile({ label: "Cycle time", value: fmtDur(stats.medianDurationMs), unit: "median", sub: "p90 " + fmtDur(stats.p90DurationMs) }),
    ovTile({ label: "Queue", value: by("Ready").length, unit: "Ready", sub: wip + " in progress · " + by("Backlog").length + " in backlog" }),
    ovTile({ label: "Awaiting your review", value: review.length, href: "#recent-runs", attn: review.length > 0, sub: review.length ? "oldest " + ago(oldest) : "nothing waiting" }),
    ovTile({ label: "Blocked", value: blocked.length, href: "#board", sub: blocked.length ? "see the board" : "nothing stuck", subCls: blocked.length ? "link" : "" }),
  ].join("");
  renderGreeting();
}

let ovAgents = null, ovAgentsAt = 0;
async function ovLoadAgents() {
  try {
    const r = await fetch(api("/api/agents")).then((res) => res.json());
    ovAgents = r.agents || [];
    ovAgentsAt = Date.now();
    if (summary) ovRenderAgents(summary.snapshot);
  } catch (_) { /* keep last known / fallback labels */ }
}
function ovRenderAgents(snap) {
  const list = ovAgents || Object.keys(AGENT_LABELS).map((id) => ({ id, label: AGENT_LABELS[id], enabled: true, available: true, detail: "" }));
  $("ov-agents").innerHTML = list.map((a) => {
    const id = a.id;
    const label = a.label || AGENT_LABELS[id] || id;
    const p = (snap.pauses || []).find((x) => x.tool === id);
    let stCls = "ok", stText = "available", dotCls = "ok";
    if (p) {
      stCls = "warn";
      dotCls = "warn";
      stText = p.until === "manual" ? "paused until you run nightshift resume" : "paused until " + clock(p.until);
    } else if (!a.enabled) {
      stCls = "off";
      dotCls = "";
      stText = "off";
    } else if (!a.available) {
      stCls = "off";
      dotCls = "";
      stText = "not found";
    }
    const detail = id === "local" && a.detail ? '<span class="detail">' + esc(a.detail) + "</span>" : "";
    const why = p ? '<span class="why">' + esc(p.reason) + "</span>" : "";
    return '<li><span class="dot ' + dotCls + '" aria-hidden="true"></span><span>' + esc(label) + "</span>" + detail + '<span class="st ' + stCls + '">' + esc(stText) + "</span>" + why + "</li>";
  }).join("");
}

function renderWindow(snap) {
  const w = snap.window;
  let html = "";
  if (!w) {
    html = '<p class="ov-empty">No window open. The next task that starts opens one.</p>';
    $("window-len").textContent = "";
  } else {
    const startedAt = new Date(w.startedAt).getTime();
    const endsAt = new Date(w.endsAt).getTime();
    const now = Date.now();
    const left = endsAt - now;
    const hours = Math.round((endsAt - startedAt) / 3.6e6);
    $("window-len").textContent = hours + " hours";
    const elapsed = Math.max(0, Math.min(1, (now - startedAt) / Math.max(1, endsAt - startedAt)));
    const pctNow = Math.round(elapsed * 100);
    const leftText = left > 0 ? fmtDur(left) + " left" : "ended";
    const endsText = clock(w.endsAt);
    html += '<div class="ov-kv"><span class="ov-num">' + leftText + '</span><span class="muted">ends ' + endsText + "</span></div>";
    html += '<div class="ov-bar" role="progressbar" aria-label="Usage window elapsed" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + pctNow + '" aria-valuetext="' + esc(leftText + ", ends " + endsText) + '"><i style="width:' + pctNow + '%"></i></div>';
    html += '<div>Tasks this window: <span class="ov-num">' + w.tasksStarted + "</span>" + (w.maxTasks ? " / " + w.maxTasks : " · no cap") + "</div>";

    const u = w.claudeUtilization;
    const stopAt = w.stopAtUtilization;
    const uPct = u == null ? null : Math.round(u * 100);
    const limPct = Math.round(stopAt * 100);
    const amber = (u != null && u >= stopAt) || (snap.pauses || []).some((p) => p.tool === "claude");
    const marker = stopAt < 1 ? '<span class="ov-mark" style="left:calc(' + limPct + '% - 1px)" title="Stops starting tasks here"></span>' : "";
    html += '<div class="ov-kv"><span>Claude usage</span><span class="ov-num">' + (uPct == null ? "not reported yet" : uPct + "%") + "</span></div>";
    html += '<div class="ov-bar thin' + (amber ? " amber" : "") + '" role="meter" aria-label="Claude usage" aria-valuemin="0" aria-valuemax="100"' + (uPct == null ? "" : ' aria-valuenow="' + uPct + '"') + ' aria-valuetext="' + (uPct == null ? "not reported yet" : uPct + " percent used, your limit is " + limPct + " percent") + '"><i style="width:' + (uPct == null ? 0 : uPct) + '%"></i>' + marker + "</div>";
    html += '<div class="ov-kv small muted"><span>Started ' + clock(w.startedAt) + '</span><span class="ov-num" style="color:var(--accent)">' + (stopAt >= 1 ? "runs until Claude's limit" : "your limit " + limPct + "%") + "</span></div>";
  }

  const wk = snap.claudeWeekly;
  const wMax = snap.weeklyMaxUtilization;
  const wkPct = wk ? Math.round(wk.utilization * 100) : null;
  const stopPct = Math.round(wMax * 100);
  const wkMarker = wMax < 1 ? '<span class="ov-mark" style="left:calc(' + stopPct + '% - 1px)" title="Stops starting tasks here"></span>' : "";
  const reserve = wMax >= 1 ? "No daytime reserve" : "Daytime reserve " + Math.round((1 - wMax) * 100) + "% kept";
  html += '<div class="ov-kv"><span>Claude weekly usage</span><span class="ov-num">' + (wkPct == null ? "not reported yet" : wkPct + "%") + "</span></div>";
  html += '<div class="ov-bar thin" role="meter" aria-label="Claude weekly usage" aria-valuemin="0" aria-valuemax="100"' + (wkPct == null ? "" : ' aria-valuenow="' + wkPct + '"') + ' aria-valuetext="' + (wkPct == null ? "not reported yet" : wkPct + " percent used, your limit is " + stopPct + " percent") + '"><i style="width:' + (wkPct == null ? 0 : wkPct) + '%"></i>' + wkMarker + "</div>";
  html += '<div class="ov-kv small muted"><span>' + reserve + (wk && wk.resetsAt ? " · resets " + fmtTime(wk.resetsAt) : "") + '</span><span class="ov-num" style="color:var(--accent)">new jobs stop at ' + stopPct + "%</span></div>";

  $("window").innerHTML = html;
  ovRenderAgents(snap);
  if (ovAgents == null || Date.now() - ovAgentsAt > 60_000) ovLoadAgents();
}

const OV_SEG = { ready: "ov-c-ready", needsYou: "ov-c-needs-you", paused: "ov-c-paused", failed: "ov-c-failed" };
const OV_STACK = ["failed", "paused", "needsYou", "ready"];

function renderDays(days) {
  const total = (d) => OUTCOMES.reduce((a, o) => a + d[o.field], 0);
  const sums = {};
  for (const o of OUTCOMES) sums[o.field] = days.reduce((a, d) => a + d[o.field], 0);
  $("outcome-legend").innerHTML = OUTCOMES.map((o) =>
    '<span><span class="ov-sw ' + OV_SEG[o.field] + '" aria-hidden="true"></span>' + o.label + ' <span class="ov-num muted">' + sums[o.field] + "</span></span>"
  ).join("");

  const maxV = Math.max(1, ...days.map(total));
  const mid = Math.round(maxV / 2);
  const yTicks = [{ cls: "ov-ytop", v: maxV }];
  if (mid > 0 && mid !== maxV) yTicks.push({ cls: "ov-ymid", v: mid });
  yTicks.push({ cls: "ov-ybot", v: 0 });

  const n = days.length;
  const dayLabel = (d) => new Date(d.day + "T12:00").toLocaleDateString([], { month: "short", day: "numeric" });
  const tipColors = { ready: "var(--ok)", needsYou: "var(--accent)", paused: "var(--accent)", failed: "var(--bad-2)" };

  let cols = "";
  days.forEach((d, i) => {
    const aria = dayLabel(d) + ": " + d.ready + " ready for review, " + d.needsYou + " needs you, " + d.paused + " paused at limit, " + d.failed + " failed";
    let stack = "";
    let stackH = 0;
    for (const field of OV_STACK) {
      const v = d[field];
      if (!(v > 0)) continue;
      const h = Math.round((v / maxV) * 128);
      stackH += h;
      stack += '<span class="' + OV_SEG[field] + '" style="height:' + h + 'px"></span>';
    }
    cols += '<button type="button" class="ov-day" data-i="' + i + '" data-stack="' + stackH + '" aria-label="' + esc(aria) + '"><span class="ov-stack" aria-hidden="true">' + stack + "</span></button>";
  });

  const empty = !days.some(total);
  let html = '<div class="ov-plot"><div class="ov-yaxis" aria-hidden="true">' + yTicks.map((t) => '<span class="' + t.cls + '">' + t.v + "</span>").join("") + '</div><div class="ov-area"><div class="ov-base" aria-hidden="true"></div><div class="ov-cols">' + cols + '</div><div class="ov-tip" role="tooltip"></div>' + (empty ? '<div class="ov-empty">No finished runs in the last 14 days.</div>' : "") + "</div></div>";

  html += '<div class="ov-xaxis" aria-hidden="true"><span></span><div class="ov-xticks">';
  days.forEach((d, i) => {
    const show = (n - 1 - i) % 2 === 0;
    let tick = "";
    if (show) tick = i === n - 1 ? "Today" : String(new Date(d.day + "T12:00").getDate());
    html += "<span>" + tick + "</span>";
  });
  html += "</div></div>";

  html += '<table class="ov-sr"><caption>Outcomes per day, last 14 days</caption><thead><tr><th>Day</th>' + OUTCOMES.map((o) => "<th>" + o.label + "</th>").join("") + "</tr></thead><tbody>";
  for (const d of days) {
    html += "<tr><td>" + esc(dayLabel(d)) + "</td>" + OUTCOMES.map((o) => "<td>" + d[o.field] + "</td>").join("") + "</tr>";
  }
  html += "</tbody></table>";

  const wrap = $("days");
  wrap.innerHTML = html;
  const tip = wrap.querySelector(".ov-tip");
  const showTip = (btn) => {
    const i = +btn.dataset.i;
    const d = days[i];
    const t = total(d);
    tip.innerHTML = '<span class="ov-tip-h">' + esc(dayLabel(d)) + " · " + t + " run" + (t === 1 ? "" : "s") + "</span>" +
      OUTCOMES.map((o) => '<span class="ov-tip-row"><span>' + o.label + '</span><span class="ov-num" style="color:' + tipColors[o.field] + '">' + d[o.field] + "</span></span>").join("");
    const stackH = +btn.dataset.stack || 0;
    tip.style.bottom = (stackH + 10) + "px";
    tip.style.top = "auto";
    tip.style.left = "";
    tip.style.right = "";
    tip.style.transform = "";
    if (i < 2) {
      tip.style.left = btn.offsetLeft + "px";
    } else if (i > n - 4) {
      tip.style.right = (btn.parentElement.clientWidth - btn.offsetLeft - btn.offsetWidth) + "px";
    } else {
      tip.style.left = (btn.offsetLeft + btn.offsetWidth / 2) + "px";
      tip.style.transform = "translateX(-50%)";
    }
    tip.classList.add("on");
  };
  const hideTip = () => tip.classList.remove("on");
  wrap.querySelectorAll(".ov-day").forEach((btn) => {
    btn.addEventListener("mouseenter", () => showTip(btn));
    btn.addEventListener("focus", () => showTip(btn));
    btn.addEventListener("mouseleave", hideTip);
    btn.addEventListener("blur", hideTip);
  });
}

function ovHBars(rows, fmt) {
  const maxV = Math.max(1, ...rows.map((r) => r.value));
  return rows.map((r) => {
    const p = Math.round((r.value / maxV) * 100);
    return '<li title="' + esc(r.title || "") + '"><span class="lbl">' + r.label + '</span><span class="ov-bar" aria-hidden="true"><i style="width:' + p + '%"></i></span><span class="val">' + fmt(r.value) + "</span></li>";
  }).join("");
}
function renderReasons(reasons) {
  const sum = reasons.reduce((a, r) => a + r.count, 0);
  $("reasons-meta").textContent = sum ? sum + " failed" : "";
  $("reasons").innerHTML = reasons.length
    ? ovHBars(reasons.map((r) => ({ label: esc(r.kind), value: r.count, title: "e.g. " + r.example })), (v) => v + (v === 1 ? " run" : " runs"))
    : '<li class="ov-empty">No failed runs.</li>';
}
function renderPhases(avg) {
  const names = { setup: "Setup", planning: "Plan", coding: "Code", checks: "Checks", review: "Review", fixing: "Fix rounds" };
  const rows = Object.keys(names).filter((k) => avg[k] != null);
  $("phases").innerHTML = rows.length
    ? ovHBars(rows.map((k) => ({ label: names[k], value: avg[k], title: "Average for the " + names[k] + " step: " + fmtDur(avg[k]) })), fmtDur)
    : '<li class="ov-empty">No finished runs yet.</li>';
}

function ovAppMark(n) {
  if (apps.find((x) => x.name === n)?.icon) return appLogo(n, "ov-logo");
  return '<span class="ov-mono" aria-hidden="true">' + esc((n || "?")[0].toUpperCase()) + "</span>";
}
function renderApps() {
  if (!summary) return;
  const byApp = summary.stats.byApp;
  const names = [...new Set([...apps.map((a) => a.name), ...Object.keys(byApp)])];
  const count = (n, s) => boardTasks.filter((t) => t.app === n && (Array.isArray(s) ? s.includes(t.status) : t.status === s)).length;
  $("apps-meta").textContent = names.length + " app" + (names.length === 1 ? "" : "s");
  $("apps").innerHTML = '<table class="ov-table"><thead><tr><th>App</th><th class="num">Queue</th><th class="num">In progress</th><th class="num">In review</th><th class="num">Blocked</th><th class="num">Runs</th><th class="num">PRs</th><th class="num">Failed</th><th class="num">Success</th><th class="num">Median</th></tr></thead><tbody>' +
    names.map((n) => {
      const a = byApp[n] || { started: 0, ready: 0, needsYou: 0, failed: 0 }, cfg = apps.find((x) => x.name === n);
      const fin = a.ready + a.needsYou + a.failed;
      const ip = count(n, IN_PROGRESS), bl = count(n, "Blocked");
      const repo = cfg ? esc(cfg.githubRepo) + " · branch " + esc(cfg.baseBranch) : "not configured";
      return '<tr><td><div class="ov-app">' + ovAppMark(n) + "<div><b>" + esc(n) + '</b><div class="ov-repo">' + repo + "</div></div></div></td>" +
        '<td class="num">' + count(n, "Ready") + '</td><td class="num' + (ip > 0 ? " ov-pos-ok" : "") + '">' + ip + '</td><td class="num">' + count(n, "In review") + '</td><td class="num' + (bl > 0 ? " ov-pos-warn" : "") + '">' + bl +
        '</td><td class="num">' + a.started + '</td><td class="num">' + a.ready + '</td><td class="num">' + a.failed + '</td><td class="num">' + (fin ? Math.round(a.ready / fin * 100) + "%" : "—") + '</td><td class="num">' + fmtDur(a.medianDurationMs) + "</td></tr>";
    }).join("") + "</tbody></table>";
}

function ovChip(r) {
  if (r.result === "running") {
    return '<span class="ov-chip running"><span class="dot" aria-hidden="true"></span>Running now: ' + esc(r.phase || "starting") + "</span>";
  }
  const o = outcome(r.result);
  return '<span class="ov-chip ' + r.result + '">' + o.icon + " " + esc(o.label) + "</span>";
}
function renderRuns(runs) {
  const list = runs.slice(0, 50);
  const running = list.filter((r) => r.result === "running").length;
  $("runs-meta").textContent = list.length + " run" + (list.length === 1 ? "" : "s") + (running ? " · " + running + " running" : "");
  if (!list.length) {
    $("runs").innerHTML = '<div class="ov-empty" style="padding:16px 20px">No runs logged yet.</div>';
    return;
  }
  const today = new Date().toDateString();
  $("runs").innerHTML = '<table class="ov-table ov-runs"><thead><tr><th>Task</th><th>App</th><th>Result</th><th>Started</th><th>Took</th><th>Fix rounds</th><th>Detail</th></tr></thead><tbody>' +
    list.map((r) => {
      const started = new Date(r.startedAt);
      const startedText = started.toDateString() === today ? clock(r.startedAt) : fmtTime(r.startedAt);
      const took = '<span class="ov-num">' + fmtDur(r.durationMs ?? (Date.now() - started.getTime())) + "</span>";
      let detail;
      if (r.prUrl) {
        const m = /\/pull\/(\d+)/.exec(r.prUrl);
        detail = '<a href="' + esc(r.prUrl) + '" target="_blank" rel="noopener">Pull request</a>' + (m ? ' <span class="ov-prno">#' + m[1] + "</span>" : "");
      } else if (r.result === "running") {
        detail = '<span class="ov-num" style="color:var(--ok)">now: ' + esc(r.phase || "starting") + "</span>";
      } else {
        const tone = r.result === "failed" ? "bad" : (r.result === "needs-you" || r.result === "paused" ? "warn" : "");
        detail = '<span class="ov-reason' + (tone ? " " + tone : "") + '" title="' + esc(r.detail) + '">' + esc(r.detail) + "</span>";
      }
      return '<tr class="' + (r.result === "running" ? "ov-live" : "") + '"><td><span class="ov-taskkey">' + esc(r.key) + '</span> <span class="ov-tasktitle" title="' + esc(r.title) + '">' + esc(r.title) + "</span></td><td>" + appLabel(r.app) + "</td><td>" + ovChip(r) + "</td><td>" + startedText + "</td><td>" + took + "</td><td class=\"ov-num\">" + r.fixRounds + "</td><td>" + detail + "</td></tr>";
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
$("ov-first-run").onclick = () => startRun(undefined, undefined, $("ov-first-run"));

// ───── Setup checklist ─────
function ovCheckText(s) {
  return esc(s).replace(/`([^`]+)`/g, "<code>$1</code>");
}
const OV_CHECK = { ok: { icon: "✔", sr: "Passed" }, fail: { icon: "✘", sr: "Needs fixing" }, info: { icon: "–", sr: "Info" } };
function ovCheckItem(it) {
  const { icon, sr } = OV_CHECK[it.state] || OV_CHECK.info;
  return '<li class="ov-check-item ov-check-' + it.state + '"><span class="ov-check-icon" aria-hidden="true">' + icon + '</span><div><span class="ov-sr">' + sr + ': </span><span class="ov-check-name">' + esc(it.name) + '</span> <span class="ov-check-detail">' + ovCheckText(it.detail) + '</span>' + (it.hint ? '<p class="ov-check-hint">Fix: ' + ovCheckText(it.hint) + '</p>' : '') + '</div></li>';
}
function ovChecklist(res) {
  if (!res || res.error || !res.items || !res.items.length) {
    return {
      state: "empty",
      meta: res && res.error ? "Couldn't run the checks" : "No checks yet",
      html: '<p class="ov-check-empty">' + (res && res.error ? esc(res.error) + ". " : "") + 'Press Re-check, or run <code>nightshift doctor</code> in a terminal.</p>',
    };
  }
  if (res.allGreen || res.counts.fail === 0) {
    const n = res.items.length;
    const lastRunDetail = (res.items.find((i) => i.name === "last run") || {}).detail || "—";
    return {
      state: "green",
      meta: "All set · " + n + " checks",
      html: '<p class="ov-check-green"><span aria-hidden="true">✔</span> Everything is set up. Last run: ' + esc(lastRunDetail) + '.</p><details class="ov-check-all"><summary>Show all ' + n + ' checks</summary><ul class="ov-checks">' + res.items.map(ovCheckItem).join("") + '</ul></details>',
    };
  }
  const fail = res.counts.fail;
  const n = res.items.length;
  return {
    state: "todo",
    meta: fail === 1 ? "1 of " + n + " needs fixing" : fail + " of " + n + " need fixing",
    html: '<ul class="ov-checks" aria-label="Setup checks">' + res.items.map(ovCheckItem).join("") + '</ul>' + (res.stallUrl ? '<p class="ov-check-stall">Stuck? Run <code>nightshift doctor --report</code> and open <a href="' + esc(res.stallUrl) + '" target="_blank" rel="noopener">' + esc(res.stallUrl) + '</a></p>' : ''),
  };
}
function ovFeedbackVisible(fb) {
  return !!(fb && fb.show);
}
function renderFeedback(fb) {
  $("ov-feedback").hidden = !ovFeedbackVisible(fb);
  if (ovFeedbackVisible(fb)) $("ov-feedback-link").href = fb.url;
}
async function ovDismissFeedback() {
  $("ov-feedback").hidden = true;
  send("/api/feedback/dismiss", "POST").catch(() => {});
  $("check-refresh").focus();
}
let ovCheckBusy = false;
async function ovLoadChecklist(refresh) {
  if (ovCheckBusy) return;
  ovCheckBusy = true;
  $("ov-check").setAttribute("aria-busy", "true");
  $("check-refresh").setAttribute("aria-disabled", "true");
  $("check-meta").textContent = "Checking your setup…";
  try {
    let r;
    try {
      r = await fetch(api("/api/checklist" + (refresh ? "?refresh=1" : ""))).then((x) => x.json());
    } catch (e) {
      r = { error: e.message };
    }
    const v = ovChecklist(r);
    $("check-meta").textContent = v.meta;
    $("checks").innerHTML = v.html;
    $("ov-check").dataset.state = v.state;
  } finally {
    $("ov-check").removeAttribute("aria-busy");
    $("check-refresh").removeAttribute("aria-disabled");
    ovCheckBusy = false;
  }
}
$("check-refresh").onclick = () => ovLoadChecklist(true);
ovLoadChecklist(false);
$("ov-feedback-dismiss").onclick = ovDismissFeedback;
$("ov-feedback").addEventListener("keydown", (e) => { if (e.key === "Escape") ovDismissFeedback(); });

function renderOverview() {
  const { snapshot, stats } = summary;
  const firstDay = stats.runs.length === 0;
  $("view-overview").classList.toggle("ov-firstday", firstDay);
  $("ov-first").hidden = !firstDay;
  renderFeedback(summary.feedback);
  renderTiles(); renderWindow(snapshot);
  renderDays(stats.days);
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
  if (/failed|ENOENT|error|Couldn't|Failed/i.test(m[2])) cls = "bad";
  else if (/Paused|paused|Needs you|Stopping/.test(m[2])) cls = "warn";
  else if (IDLE.test(m[2])) cls = "quiet";
  const urlRe = /https?:\/\/[^\s<]+[^\s<.,;:)]/g;
  const parts = [];
  let last = 0, um;
  while ((um = urlRe.exec(msg)) !== null) {
    parts.push({ kind: "text", v: msg.slice(last, um.index) });
    parts.push({ kind: "url", v: um[0] });
    last = um.index + um[0].length;
  }
  parts.push({ kind: "text", v: msg.slice(last) });
  const keyRe = /\b([A-Z][A-Z0-9]+-\d+)\b/g;
  msg = parts.map((p) => {
    if (p.kind === "url") return '<a href="' + p.v + '" target="_blank" rel="noopener">' + p.v + "</a>";
    return p.v.replace(keyRe, '<span class="k">$1</span>');
  }).join("");
  const timeStr = t && !isNaN(t) ? t.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
  const fullTs = t && !isNaN(t) ? t.toLocaleString() : "";
  return '<div class="ov-ln' + (cls ? " " + cls : "") + '"><span class="t" title="' + esc(fullTs) + '">' + timeStr + '</span><span class="m">' + msg + "</span></div>";
}
function renderLog() {
  const f = $("log-filter").value.toLowerCase(), quiet = $("log-quiet").checked;
  const shown = lines.filter((l) => (!f || l.toLowerCase().includes(f)) && !(quiet && IDLE.test(l)));
  if (!shown.length) {
    logEl.innerHTML = '<p class="ov-empty">' + (lines.length > 0 ? "No lines match this filter." : "Nothing logged yet.") + "</p>";
  } else {
    logEl.innerHTML = shown.slice(-1000).map(lineHtml).join("");
  }
  const active = !!(f || quiet);
  $("log-count").textContent = shown.length + " lines" + (active ? " of " + lines.length : " · streaming");
  if ($("log-follow").checked) logEl.scrollTop = logEl.scrollHeight;
}
$("log-filter").oninput = renderLog;
$("log-quiet").onchange = renderLog;
$("log-follow").onchange = renderLog;
function connectLog() {
  const es = new EventSource(api("/api/logs"));
  es.onopen = () => { setLogStream(true); $("log-live").className = "dot live"; };
  es.onerror = () => { setLogStream(false); $("log-live").className = "dot warn"; };
  es.addEventListener("backlog", (e) => { lines.length = 0; lines.push(...JSON.parse(e.data)); renderLog(); });
  es.addEventListener("lines", (e) => {
    lines.push(...JSON.parse(e.data));
    if (lines.length > 5000) lines.splice(0, lines.length - 5000);
    renderLog();
    loadSummary(); // a new log line can change the stats
  });
}
