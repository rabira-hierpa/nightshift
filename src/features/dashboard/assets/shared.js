"use strict";

const token = new URLSearchParams(location.search).get("token");
const api = (p) => p + (token ? (p.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(token) : "");
const send = (path, method, body) => fetch(api(path), { method, headers: { "x-nightshift": "1", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }).then(async (r) => { const j = await r.json(); if (!r.ok) { const e = new Error(j.error || r.statusText); e.issues = j.issues; throw e; } return j; });
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

const fmtDur = (ms) => {
  if (ms == null) return "—";
  const m = Math.round(ms / 60000);
  if (m < 1) return Math.round(ms / 1000) + "s";
  if (m < 60) return m + "m";
  if (m < 2880) return Math.floor(m / 60) + "h " + (m % 60) + "m";
  return Math.round(m / 1440) + "d";
};
const fmtTime = (iso) => iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
const ago = (iso) => {
  if (!iso) return "never";
  const s = Math.round((Date.now() - new Date(iso)) / 1000);
  if (s < 60) return s + "s ago";
  if (s < 3600) return Math.round(s / 60) + "m ago";
  if (s < 86400) return Math.round(s / 3600) + "h ago";
  return Math.round(s / 86400) + "d ago";
};
const pct = (v) => v == null ? "—" : Math.round(v * 100) + "%";

// ───── Views ─────
function show() {
  const v = (location.hash || "#overview").slice(1).split("/")[0];
  const name = ["overview", "board", "settings"].includes(v) ? v : "overview";
  document.querySelectorAll(".view").forEach((el) => el.classList.toggle("on", el.id === "view-" + name));
  document.querySelectorAll("#nav a").forEach((a) => {
    const on = a.dataset.view === name;
    a.classList.toggle("on", on);
    if (on) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
  if (name === "settings") openSettings();
  if (name === "overview") loadSummary();
}
window.addEventListener("hashchange", show);

// ───── App identity: logos ─────
let apps = [];
const appLogo = (name, cls) => {
  const a = apps.find((x) => x.name === name);
  if (a && a.icon && a.icon.type === "emoji") return '<span class="emoji">' + esc(a.icon.emoji) + "</span>";
  if (a && a.icon) return '<img class="logo ' + (cls || "") + '" alt="" src="' + api("/api/app-logo?app=" + encodeURIComponent(name)) + '">';
  return '<span class="logo ' + (cls || "") + '"></span>';
};
const appLabel = (name) => '<span class="app">' + appLogo(name) + esc(name || "—") + "</span>";

// Outcome = status job: reserved status colors, always paired with an icon and a label.
const OUTCOMES = [
  { key: "ready", field: "ready", label: "Ready for review", icon: "✓", color: "--good" },
  { key: "needs-you", field: "needsYou", label: "Needs you", icon: "!", color: "--warning" },
  { key: "paused", field: "paused", label: "Paused (limit)", icon: "⏸", color: "--serious" },
  { key: "failed", field: "failed", label: "Failed", icon: "✕", color: "--critical" },
];
const RUNNING = { label: "Running", icon: "●", color: "--series-1" };
const chip = (o) => '<span class="chip"><i style="background:var(' + o.color + ')"></i>' + o.icon + " " + esc(o.label) + "</span>";
const outcome = (r) => OUTCOMES.find((o) => o.key === r) || RUNNING;

const COLUMNS = [
  { status: "Backlog", color: "--text-muted", icon: "○" },
  { status: "Ready", color: "--series-1", icon: "◎" },
  { status: "Planning", color: "--series-1", icon: "●" },
  { status: "Coding", color: "--series-1", icon: "●" },
  { status: "Verifying", color: "--series-1", icon: "●" },
  { status: "Blocked", color: "--critical", icon: "✕" },
  { status: "In review", color: "--warning", icon: "!" },
  { status: "Done", color: "--good", icon: "✓" },
];
const IN_PROGRESS = ["Planning", "Coding", "Verifying"];
const STARTABLE = ["Backlog", "Ready", "Blocked"];

let summary, boardTasks = [], boardMeta = {};

const AGENT_LABELS = { claude: "Claude Code", cursor: "Cursor", codex: "Codex", local: "Local model" };
const ROLE_LABELS = { plan: "Plan", code: "Code", review: "Review" };
const TOOL_SHORT = { claude: "Claude", cursor: "Cursor", codex: "Codex", local: "Local model" };
const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function renderHeader(snap, stats, jobs) {
  const running = stats.runs.find((r) => r.result === "running");
  let kind = "", text = "Idle · waiting for the next tick";
  if (snap.runningPid && running) { kind = "running"; text = "Running " + running.key + " · " + (running.phase || "starting"); }
  else if (snap.runningPid) { kind = "running"; text = "Run in progress"; }
  else if (snap.pauses.length) {
    kind = "paused";
    text = "Paused · " + snap.pauses.map((p) => TOOL_SHORT[p.tool] + " " + (p.until === "manual" ? "until resumed" : "until " + clock(p.until))).join(", ");
  } else if (snap.window && snap.window.maxTasks && snap.window.tasksStarted >= snap.window.maxTasks) {
    kind = "paused";
    text = "Window full · next opens " + clock(snap.window.endsAt);
  }
  $("state").className = "status-pill " + kind;
  $("state").innerHTML = '<span class="dot" aria-hidden="true"></span><span>' + esc(text) + "</span>";
  $("tick").textContent = "Last tick " + ago(snap.lastTick);
  jobs = jobs || {};
  const roles = Object.keys(ROLE_LABELS);
  $("models-pill").innerHTML = roles.map((r) => '<span class="role">' + r + "</span><span>" + esc(jobs[r] ? AGENT_LABELS[jobs[r].agent] : "none") + "</span>").join('<span class="sep" aria-hidden="true">·</span>');
  $("models-pill").title = roles.map((r) => ROLE_LABELS[r] + ": " + (jobs[r] ? AGENT_LABELS[jobs[r].agent] + " · " + (jobs[r].model || "default model") : "no agent available")).join("\n");
}

async function loadSummary() {
  try {
    summary = await fetch(api("/api/summary")).then((x) => x.json());
    apps = summary.apps;
    const { snapshot, stats } = summary;
    renderHeader(snapshot, stats, summary.jobs);
    renderOverview();
  } catch (e) {
    $("state").className = "status-pill error";
    $("state").innerHTML = '<span class="dot" aria-hidden="true"></span><span>Dashboard server unreachable</span>';
  }
}

function setLogStream(ok) {
  $("conn").innerHTML = '<span class="dot ' + (ok ? "live" : "warn") + '"></span><span>' + (ok ? "Log stream live" : "Reconnecting…") + "</span>";
}

function runResultToast(r, key) {
  const k = r.task || key;
  if (r.alreadyRunning) return { kind: "ok", html: k ? "A run is in progress; " + esc(k) + " goes next" : "A run is already in progress" };
  if (r.runStarted) return k
    ? { kind: "ok", html: '<b>' + esc(k) + ' started</b>' }
    : { kind: "ok", html: '<b>Run started</b> · <a href="#overview" data-live-log>follow the live log</a>' };
  return { kind: "error", html: "Couldn't start a run; see the log" };
}

function toast(html, kind) {
  const el = document.createElement("div");
  el.className = "toast" + (kind === "error" ? " error" : "");
  el.innerHTML = '<i class="toast-dot" aria-hidden="true"></i><span class="toast-msg">' + html + '</span><button type="button" class="toast-x" aria-label="Dismiss"><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"></path></svg></button>';
  const timer = setTimeout(() => el.remove(), 5000);
  el.querySelector(".toast-x").onclick = () => { clearTimeout(timer); el.remove(); };
  $("toasts").appendChild(el);
  return el;
}

$("toasts").addEventListener("click", (e) => {
  const a = e.target.closest("a[data-live-log]");
  if (!a) return;
  e.preventDefault();
  if (location.hash !== "#overview") location.hash = "#overview";
  show();
  $("live-log").scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
});

async function startRun(pageId, key, btn) {
  if (btn) btn.disabled = true;
  try {
    const r = await send("/api/run" + (pageId ? "?task=" + encodeURIComponent(pageId) : ""), "POST");
    const t = runResultToast(r, key);
    toast(t.html, t.kind);
    loadSummary(); loadBoard(true);
  } catch (e) { toast(esc(e.message), "error"); }
  finally { if (btn) btn.disabled = false; }
}
$("run-now").onclick = () => startRun(undefined, undefined, $("run-now"));

document.addEventListener("DOMContentLoaded", () => {
  show(); loadSummary(); loadBoard(false); connectLog();
  setInterval(loadSummary, 15000);
  setInterval(() => { if (!document.hidden) loadBoard(true); }, 60000);
});

