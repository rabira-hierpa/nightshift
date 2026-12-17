/* nightshift.rzcodes.com · motion. GSAP + ScrollTrigger + Flip + Lenis, all served from this site.
   Everything here is an enhancement: the page reads the same without it. */
(function () {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  const hasGsap = typeof window.gsap !== "undefined";

  /* Copy buttons (work without GSAP) */
  $$(".copy-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const text = ($("#" + btn.dataset.copy) || {}).textContent || "";
      if (navigator.clipboard) navigator.clipboard.writeText(text.trim()).catch(() => {});
      btn.classList.add("is-copied");
      btn.setAttribute("aria-label", "Copied");
      setTimeout(() => { btn.classList.remove("is-copied"); btn.setAttribute("aria-label", "Copy install command"); }, 1800);
    });
  });

  /* Dashboard tabs, Run now, Start now (work without GSAP) */
  const tabs = $$("[data-dash-tab]");
  tabs.forEach((b) => b.addEventListener("click", () => {
    tabs.forEach((t) => { const on = t === b; t.classList.toggle("is-active", on); t.setAttribute("aria-selected", String(on)); });
    $$("[data-dash-view]").forEach((v) => { v.hidden = v.dataset.dashView !== b.dataset.dashTab; v.classList.toggle("is-active", !v.hidden); });
    if (hasGsap && !reduced) gsap.from(`[data-dash-view="${b.dataset.dashTab}"] > *`, { y: 10, opacity: 0, stagger: 0.05, duration: 0.4, ease: "power2.out" });
  }));
  const dashStatus = $("#dash-status");
  const setDash = (t) => { if (dashStatus) dashStatus.innerHTML = '<span class="live-dot" aria-hidden="true"></span>' + t; };
  const runBtn = $("#dash-run-now");
  if (runBtn) runBtn.addEventListener("click", () => {
    setDash("Run started · checking PRs…");
    setTimeout(() => setDash("Running NS-28 · planning"), 1400);
    setTimeout(() => setDash("Idle · next tick in 15m"), 4200);
  });
  $$("[data-start]").forEach((b) => b.addEventListener("click", () => {
    b.textContent = "Started " + b.dataset.start;
    b.disabled = true;
    setDash("Running " + b.dataset.start + " · planning");
  }));

  /* Usage window countdown */
  const countdown = $("#window-countdown");
  let left = 134;
  setInterval(() => { left = left > 1 ? left - 1 : 300; if (countdown) countdown.textContent = `5h · ${Math.floor(left / 60)}h ${String(left % 60).padStart(2, "0")}m left`; }, 60000);

  /* Stars: sparse, twinkling, drifting; the hero also gets the odd shooting star */
  $$(".star-canvas").forEach((canvas) => {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const shooting = canvas.hasAttribute("data-shooting");
    let w = 0, h = 0, stars = [], meteor = null, visible = true;
    const seed = () => {
      const n = Math.max(24, Math.min(110, Math.floor((w * h) / 9000)));
      stars = Array.from({ length: n }, (_, i) => ({
        x: Math.random() * w, y: Math.random() * h,
        r: i % 13 === 0 ? 1.6 : Math.random() < 0.7 ? 0.7 : 1.1,
        a: 0.18 + Math.random() * 0.45, p: Math.random() * Math.PI * 2, s: 0.4 + Math.random() * 0.9,
        dx: (Math.random() - 0.5) * 0.03, c: Math.random() < 0.7 ? "255,255,255" : "255,226,190",
      }));
    };
    const resize = () => {
      const r = canvas.parentElement.getBoundingClientRect();
      w = Math.max(1, r.width | 0); h = Math.max(1, r.height | 0);
      canvas.width = w * dpr; canvas.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      seed(); draw(0);
    };
    const draw = (t) => {
      ctx.clearRect(0, 0, w, h);
      for (const s of stars) {
        if (!reduced && t) s.x = (s.x + s.dx + w) % w;
        const tw = reduced ? 1 : 0.6 + 0.4 * Math.sin(t * 0.001 * s.s + s.p);
        ctx.fillStyle = `rgba(${s.c},${(s.a * tw).toFixed(3)})`;
        ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2); ctx.fill();
        if (s.r > 1.5) { ctx.fillStyle = `rgba(${s.c},${(0.08 * tw).toFixed(3)})`; ctx.beginPath(); ctx.arc(s.x, s.y, 5, 0, Math.PI * 2); ctx.fill(); }
      }
      if (shooting && !reduced) {
        if (!meteor && Math.random() < 0.004) meteor = { x: Math.random() * w * 0.7 + w * 0.2, y: Math.random() * h * 0.35, life: 0 };
        if (meteor) {
          meteor.life += 1;
          const len = 120, k = meteor.life * 9, x = meteor.x - k, y = meteor.y + k * 0.45;
          const g = ctx.createLinearGradient(x, y, x + len, y - len * 0.45);
          const fade = Math.max(0, 1 - meteor.life / 55);
          g.addColorStop(0, `rgba(255,236,210,${0.9 * fade})`); g.addColorStop(1, "rgba(255,236,210,0)");
          ctx.strokeStyle = g; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + len, y - len * 0.45); ctx.stroke();
          if (meteor.life > 55) meteor = null;
        }
      }
    };
    resize();
    if ("ResizeObserver" in window) new ResizeObserver(resize).observe(canvas.parentElement);
    if (!reduced) {
      if ("IntersectionObserver" in window) new IntersectionObserver((e) => { visible = e[0].isIntersecting; }).observe(canvas);
      const loop = (t) => { if (visible && !document.hidden) draw(t); requestAnimationFrame(loop); };
      requestAnimationFrame(loop);
    }
  });

  if (!hasGsap) return;
  gsap.registerPlugin(ScrollTrigger, Flip);

  /* Header and progress bar */
  const header = $(".site-header");
  ScrollTrigger.create({ start: 40, end: "max", onToggle: (self) => header.classList.toggle("is-scrolled", self.isActive) });
  gsap.to(".scroll-progress", { scaleX: 1, ease: "none", scrollTrigger: { start: 0, end: "max", scrub: 0.3 } });

  /* The clock in the header follows the night as you scroll: 22:40 at the top, 09:10 at the bottom */
  const clock = $("#live-clock"), phase = $("#clock-phase");
  const START = 22 * 60 + 40, END = 24 * 60 + 9 * 60 + 10;
  const phases = [[0.12, "bedtime"], [0.55, "deep night"], [0.8, "before dawn"], [1.01, "morning"]];
  ScrollTrigger.create({
    start: 0, end: "max",
    onUpdate: (self) => {
      const m = Math.round(START + (END - START) * self.progress) % 1440;
      clock.textContent = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
      phase.textContent = phases.find(([p]) => self.progress < p)[1];
      document.documentElement.style.setProperty("--dawn", Math.max(0, (self.progress - 0.55) / 0.45).toFixed(3));
    },
  });

  if (reduced) {
    document.documentElement.style.setProperty("--dawn", "0.4");
    $$(".timeline-step").forEach((s) => s.classList.add("is-lit"));
    gsap.set("#timeline-rail-fill", { height: "calc(100% - 214px)" });
    return;
  }

  /* Smooth scrolling */
  if (typeof window.Lenis !== "undefined") {
    const lenis = new Lenis({ lerp: 0.1, smoothWheel: true });
    lenis.on("scroll", ScrollTrigger.update);
    gsap.ticker.add((t) => lenis.raf(t * 1000));
    gsap.ticker.lagSmoothing(0);
    $$('a[href^="#"]').forEach((a) => a.addEventListener("click", (e) => {
      const target = $(a.getAttribute("href"));
      if (target) { e.preventDefault(); lenis.scrollTo(target, { offset: -70 }); }
    }));
  }

  /* Hero entrance and moon */
  const intro = gsap.timeline({ defaults: { ease: "expo.out" } });
  intro.from(".eyebrow", { y: 10, opacity: 0, duration: 0.8 })
    .from(".hero-line", { yPercent: 110, duration: 1.2, stagger: 0.14 }, 0.1)
    .from(".hero-fade", { y: 14, opacity: 0, duration: 0.9, stagger: 0.1 }, 0.7)
    .from(".moon", { y: 60, opacity: 0, rotate: -25, duration: 2.2, ease: "power3.out" }, 0)
    .from(".status-strip", { y: 30, opacity: 0, duration: 1 }, 1);
  gsap.to(".moon", { y: -8, rotate: 4, duration: 5, ease: "sine.inOut", yoyo: true, repeat: -1, delay: 2.2 });
  gsap.to(".moon svg", { yPercent: 70, opacity: 0.2, ease: "none", scrollTrigger: { trigger: ".hero", start: "top top", end: "bottom top", scrub: true } });
  gsap.to(".hero .container", { y: 60, opacity: 0.4, ease: "none", scrollTrigger: { trigger: ".hero", start: "top top", end: "bottom top", scrub: true } });

  /* Words light up as you read */
  $$(".reveal-words").forEach((el) => {
    const walk = (node) => {
      for (const child of Array.from(node.childNodes)) {
        if (child.nodeType === 3) {
          const frag = document.createDocumentFragment();
          child.textContent.split(/(\s+)/).forEach((part) => {
            if (!part) return;
            if (/^\s+$/.test(part)) frag.appendChild(document.createTextNode(part));
            else { const s = document.createElement("span"); s.className = "w"; s.textContent = part; frag.appendChild(s); }
          });
          child.replaceWith(frag);
        } else walk(child);
      }
    };
    walk(el);
    gsap.fromTo(el.querySelectorAll(".w"), { opacity: 0.18 }, { opacity: 1, stagger: 0.04, ease: "none", scrollTrigger: { trigger: el, start: "top 80%", end: "bottom 45%", scrub: true } });
  });

  /* Section headings and grids rise in */
  $$(".section-rule").forEach((el) => gsap.from(el.children, { y: 28, opacity: 0, duration: 1, stagger: 0.08, ease: "expo.out", scrollTrigger: { trigger: el, start: "top 85%" } }));
  [".card-grid", ".rule-list", ".cli-commands", ".agents-list"].forEach((sel) => $$(sel).forEach((el) =>
    gsap.from(el.children, { y: 26, opacity: 0, duration: 0.9, stagger: 0.08, ease: "expo.out", scrollTrigger: { trigger: el, start: "top 85%" } })));
  gsap.from(".rule-hero", { scale: 0.94, opacity: 0, duration: 1.1, ease: "expo.out", scrollTrigger: { trigger: ".rules-grid", start: "top 80%" } });
  const big = $(".rule-big");
  if (big) { const o = { v: 100 }; gsap.to(o, { v: 0, duration: 1.8, ease: "power3.out", scrollTrigger: { trigger: ".rules-grid", start: "top 80%" }, onUpdate: () => { big.textContent = "$" + Math.round(o.v); } }); }

  /* Timeline: the rail fills as you scroll; each step lights when the rail reaches it */
  const steps = $$(".timeline-step");
  const rail = $("#timeline-rail-fill"), tl = $("#timeline");
  const railBg = $(".timeline-rail-bg");
  ScrollTrigger.create({
    trigger: tl, start: "top 62%", end: () => `+=${railBg.offsetHeight}`,
    onUpdate: (self) => {
      const px = self.progress * railBg.offsetHeight;
      rail.style.height = px + "px";
      let current = null;
      steps.forEach((s) => { const lit = px >= s.offsetTop + 12; s.classList.toggle("is-lit", lit); if (lit) current = s; });
      steps.forEach((s) => s.classList.toggle("is-current", s === current));
    },
  });
  steps.forEach((s) => gsap.from(s.querySelector(".timeline-card"), { x: 40, opacity: 0, duration: 0.9, ease: "expo.out", scrollTrigger: { trigger: s, start: "top 88%" } }));

  /* Terminal types itself out the first time it is seen */
  const term = $("#terminal-body");
  if (term) {
    const lines = term.innerHTML.split("\n");
    term.innerHTML = "";
    ScrollTrigger.create({
      trigger: term, start: "top 80%", once: true,
      onEnter: async () => {
        const caret = '<span class="caret"></span>';
        let done = "";
        for (const line of lines) {
          const tmp = document.createElement("div"); tmp.innerHTML = line;
          const plain = tmp.textContent;
          for (let i = 1; i <= plain.length; i += 2) { term.innerHTML = done + plain.slice(0, i).replace(/&/g, "&amp;").replace(/</g, "&lt;") + caret; await new Promise((r) => setTimeout(r, 12)); }
          done += line + "\n";
          term.innerHTML = done + caret;
          await new Promise((r) => setTimeout(r, 260));
        }
      },
    });
  }

  /* Board: NS-27 travels from Ready to In review while its job lights up beside it */
  const card = $("#live-card"), agent = $("#live-agent"), status = $("#strip-status");
  const flow = [
    ["Ready", "queued", null, "Waiting · next tick"],
    ["Planning", "Claude Code", "plan", "Running NS-27 · planning"],
    ["Coding", "Cursor", "code", "Running NS-27 · coding"],
    ["Verifying", "Claude Code", "review", "Running NS-27 · checks and review"],
    ["In review", "draft PR", null, "NS-27 ready for review"],
  ];
  let stage = 0, boardTimer = null;
  const chipFor = (job) => (job ? ($(`.agent-row[data-job="${job}"] .agent-chip`) || {}).textContent : null);
  const advance = () => {
    stage = (stage + 1) % flow.length;
    const [col, label, job, text] = flow[stage];
    const target = $(`.board-col[data-col="${col}"] .col-body`);
    const state = Flip.getState(card);
    target.prepend(card);
    Flip.from(state, { duration: 0.8, ease: "power3.inOut", scale: true });
    $$(".board-col").forEach((c) => c.classList.toggle("is-hot", c.dataset.col === col && stage > 0 && stage < 4));
    agent.textContent = chipFor(job) || label;
    $$(".agent-row").forEach((r) => r.classList.toggle("is-active", r.dataset.job === job));
    if (status) status.textContent = text;
    boardTimer = setTimeout(advance, stage === flow.length - 1 ? 3200 : 2000);
  };
  ScrollTrigger.create({
    trigger: "#board", start: "top 85%", end: "bottom 15%",
    onToggle: (self) => { clearTimeout(boardTimer); if (self.isActive) boardTimer = setTimeout(advance, 900); },
  });

  /* Try another setup: swap who does each job */
  const presets = [["Claude Code", "Cursor", "Claude Code"], ["Claude Code", "Claude Code", "Claude Code"], ["Local model", "Cursor", "Claude Code"], ["Cursor", "Local model", "Cursor"], ["Codex", "Codex", "Codex"]];
  let preset = 0;
  const cycle = $("#cycle-agents");
  if (cycle) cycle.addEventListener("click", () => {
    preset = (preset + 1) % presets.length;
    $$(".agent-chip").forEach((chip, i) => {
      gsap.to(chip, { rotateX: 90, opacity: 0, duration: 0.18, delay: i * 0.06, ease: "power2.in", onComplete: () => {
        chip.textContent = presets[preset][i];
        gsap.fromTo(chip, { rotateX: -90, opacity: 0 }, { rotateX: 0, opacity: 1, duration: 0.3, ease: "back.out(2)" });
      } });
    });
  });

  /* Dashboard: tilts up into view, bars grow, numbers count */
  const dash = $("#dashboard-window");
  gsap.fromTo(dash, { rotateX: 22, y: 60, scale: 0.94, opacity: 0.3 }, { rotateX: 0, y: 0, scale: 1, opacity: 1, ease: "none", scrollTrigger: { trigger: ".dash-stage", start: "top 95%", end: "top 30%", scrub: 0.6 } });
  const bars = $("#chart-bars");
  if (bars) {
    const days = [[2, 0, 1], [0, 0, 0], [3, 1, 0], [1, 0, 1], [0, 0, 0], [4, 0, 1], [2, 1, 0], [0, 0, 0], [5, 1, 1], [3, 0, 0], [6, 1, 2], [2, 0, 1], [7, 2, 1], [5, 1, 0]];
    const max = 10;
    bars.innerHTML = days.map(([ok, pause, fail]) =>
      `<div class="bar" style="height:${((ok + pause + fail) / max) * 100}%">` +
      [[ok, "var(--ok)"], [pause, "var(--amber)"], [fail, "var(--bad)"]].filter(([n]) => n).map(([n, c]) => `<i style="flex:${n};background:${c}"></i>`).join("") +
      "</div>").join("");
    gsap.from(".bar", { scaleY: 0, duration: 1, stagger: 0.04, ease: "expo.out", scrollTrigger: { trigger: bars, start: "top 85%" } });
  }
  $$("[data-count]").forEach((el) => {
    const end = Number(el.dataset.count), suffix = el.dataset.suffix || "";
    const o = { v: 0 };
    gsap.to(o, { v: end, duration: 1.6, ease: "power3.out", scrollTrigger: { trigger: el, start: "top 90%" }, onUpdate: () => { el.textContent = Math.round(o.v) + suffix; } });
  });

  /* CTA: the horizon rises */
  gsap.from(".horizon", { yPercent: 30, opacity: 0, ease: "none", scrollTrigger: { trigger: ".cta-section", start: "top bottom", end: "center center", scrub: true } });
  gsap.from(".cta-heading span", { yPercent: 60, opacity: 0, stagger: 0.12, duration: 1.1, ease: "expo.out", scrollTrigger: { trigger: ".cta-section", start: "top 75%" } });

  if (!finePointer) return;

  /* Spotlight: cursor position for every .spot */
  document.addEventListener("pointermove", (e) => {
    const el = e.target.closest && e.target.closest(".spot");
    if (!el) return;
    const r = el.getBoundingClientRect();
    el.style.setProperty("--mx", `${e.clientX - r.left}px`);
    el.style.setProperty("--my", `${e.clientY - r.top}px`);
  }, { passive: true });

  /* Feature cards tilt toward the cursor */
  $$(".tilt").forEach((el) => {
    gsap.set(el, { transformPerspective: 900 });
    const rx = gsap.quickTo(el, "rotationX", { duration: 0.5, ease: "power3" });
    const ry = gsap.quickTo(el, "rotationY", { duration: 0.5, ease: "power3" });
    el.addEventListener("pointermove", (e) => {
      const r = el.getBoundingClientRect();
      ry(((e.clientX - r.left) / r.width - 0.5) * 12);
      rx(-((e.clientY - r.top) / r.height - 0.5) * 12);
    });
    el.addEventListener("pointerleave", () => { rx(0); ry(0); });
  });

  /* The dashboard leans gently toward the cursor */
  if (dash) {
    const stage = $(".dash-stage");
    const dy = gsap.quickTo(dash, "rotationY", { duration: 0.8, ease: "power3" });
    const dx = gsap.quickTo(dash, "rotationX", { duration: 0.8, ease: "power3" });
    stage.addEventListener("pointermove", (e) => {
      const r = stage.getBoundingClientRect();
      dy(((e.clientX - r.left) / r.width - 0.5) * 5);
      dx(-((e.clientY - r.top) / r.height - 0.5) * 4);
    });
    stage.addEventListener("pointerleave", () => { dx(0); dy(0); });
  }

  /* Magnetic buttons */
  $$(".magnetic").forEach((el) => {
    const x = gsap.quickTo(el, "x", { duration: 0.4, ease: "power3" });
    const y = gsap.quickTo(el, "y", { duration: 0.4, ease: "power3" });
    el.addEventListener("pointermove", (e) => {
      const r = el.getBoundingClientRect();
      x((e.clientX - r.left - r.width / 2) * 0.3);
      y((e.clientY - r.top - r.height / 2) * 0.4);
    });
    el.addEventListener("pointerleave", () => { x(0); y(0); });
  });
})();
