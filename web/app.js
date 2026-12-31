/* pvlive – Frontend. Holt nur JSON vom eigenen Server (GET), schreibt nichts. */
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const nf = (v, d = 1) => (v == null || isNaN(v) ? "–" : Number(v).toLocaleString("de-DE", { minimumFractionDigits: d, maximumFractionDigits: d }));
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const get = async (url) => { const r = await fetch(url, { cache: "no-store" }); if (!r.ok) throw new Error(r.status); return r.json(); };
  const kw = (w) => (w == null ? "–" : Math.abs(w) >= 1000 ? nf(w / 1000, 2) + " kW" : nf(w, 0) + " W");
  const kwh = (v, d) => (v == null ? "–" : nf(v, d ?? (Math.abs(v) >= 10 ? 0 : 1)));
  const pct = (v) => (v == null || !isFinite(v) ? "–" : nf(v * 100, 0) + " %");
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const MON = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];
  const MONL = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
  const C = { pv: "#f5a524", bkw: "#84cc16", bat: "#22c55e", msa: "#14b8a6", imp: "#ef4444", exp: "#3b82f6", house: "#94a3b8" };
  const RCT_START = "2022-04-19", BKW_START = "2025-07-08";

  /* ------------------------------------------------------------ Darstellung */
  $$(".theme button").forEach((b) => b.addEventListener("click", () => wpTheme.set(b.dataset.mode)));
  document.addEventListener("wp-theme", () => redrawCharts());

  /* ------------------------------------------------------------ Reiter */
  const TABS = $$(".tabs button").map((b) => b.dataset.tab);
  const loaded = {};
  function show(tab) {
    if (!TABS.includes(tab)) tab = "live";
    $$(".tabs button").forEach((b) => b.setAttribute("aria-selected", b.dataset.tab === tab));
    $$("section[data-pane]").forEach((s) => (s.hidden = s.dataset.pane !== tab));
    if (location.hash.slice(1) !== tab) history.replaceState(null, "", tab === "live" ? location.pathname : "#" + tab);
    if (!loaded[tab]) { loaded[tab] = true; ({ tag: () => loadDay(), rct: () => initHist("rct"), bkw: () => initHist("bkw"), speicher: () => loadSpeicher() })[tab]?.(); }
    requestAnimationFrame(resizeCharts);
  }
  $$(".tabs button").forEach((b) => b.addEventListener("click", () => show(b.dataset.tab)));
  addEventListener("hashchange", () => show(location.hash.slice(1)));

  /* ------------------------------------------------------------ Daten */
  let S = {}, DAILY = null, lastOk = 0; const started = Date.now();
  const v = (k) => (S[k] ? S[k].v : null);
  async function daily() { if (!DAILY) DAILY = await get("/api/daily"); return DAILY; }
  const dayVal = (d, k) => (DAILY && DAILY[d] ? DAILY[d][k] : undefined);

  /* ------------------------------------------------------------ Live */
  async function poll() {
    try {
      S = await get("/api/states"); lastOk = Date.now();
      drawFlow(); drawStatus(); drawStamp(); if (speicherTiles) speicherTiles();
    } catch (e) { /* nächster Versuch */ }
    liveState();
  }
  async function pollToday() {
    try {
      DAILY = await get("/api/daily");
      drawToday();
      const d = await get("/api/day?date=" + iso(new Date()));
      $("#events").innerHTML = eventsHtml(events(d));
    } catch (e) {}
  }
  function liveState() {
    const age = (Date.now() - lastOk) / 1000, el = $("#live");
    el.classList.toggle("stale", !!lastOk && age > 90 && age <= 300);
    el.classList.toggle("off", lastOk ? age > 300 : Date.now() - started > 20000);
  }
  setInterval(() => { if (!document.hidden) poll(); }, 15000);
  setInterval(() => { if (!document.hidden) pollToday(); }, 300000);
  setInterval(liveState, 10000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - lastOk > 14000) { poll(); pollToday(); } });

  function drawStamp() {
    const t = Object.values(S).reduce((m, s) => (s.t > m ? s.t : m), "");
    $("#stamp").textContent = "Stand " + (t ? new Date(t).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "–") + " · aktualisiert alle 15 s";
  }

  // ---- Flussbild: feste Struktur, Werte werden nur aktualisiert (Animation läuft ruhig weiter)
  const VB = { w: 360, h: 470 };
  const NODES = {
    pv:    { x: 76,  y: 92,  r: 44, ico: "i-pv",   c: C.pv,    lbl: "Dach-PV", top: true },
    shed:  { x: 284, y: 92,  r: 44, ico: "i-shed", c: C.bkw,   lbl: "Gartenhaus", top: true },
    house: { x: 180, y: 244, r: 52, ico: "i-dhh",  c: C.house, lbl: "Haus" },
    msa:   { x: 306, y: 262, r: 36, ico: "i-bat",  c: C.msa,   lbl: "MSA-Speicher", ring: true },
    bat:   { x: 76,  y: 392, r: 44, ico: "i-bat",  c: C.bat,   lbl: "RCT-Batterie", ring: true },
    grid:  { x: 284, y: 392, r: 44, ico: "i-grid", c: C.house, lbl: "Netz" },
  };
  // Punkt auf dem Kreisrand in Richtung (dx, dy)
  const edge = (n, dx, dy) => { const l = Math.hypot(dx, dy) || 1; return [n.x + (dx / l) * n.r, n.y + (dy / l) * n.r]; };
  function curve(a, b, bend) {
    const A = NODES[a], B = NODES[b];
    const [x1, y1] = edge(A, B.x - A.x, B.y - A.y), [x2, y2] = edge(B, A.x - B.x, A.y - B.y);
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2, nx = -(y2 - y1), ny = x2 - x1, l = Math.hypot(nx, ny) || 1;
    const cx = mx + (nx / l) * bend, cy = my + (ny / l) * bend;
    return `M${x1.toFixed(1)} ${y1.toFixed(1)} Q${cx.toFixed(1)} ${cy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
  }
  const LINES = {
    pv:   { d: () => curve("pv", "house", 14) },
    shed: { d: () => curve("shed", "house", -14) },
    msa:  { d: () => { const S = NODES.shed, M = NODES.msa; const [x1, y1] = edge(S, 1, 0.2), [x2, y2] = edge(M, 0.15, -1);
                       return `M${x1.toFixed(1)} ${y1.toFixed(1)} C${x1 + 26} ${y1 + 10}, ${x2 + 18} ${y2 - 60}, ${x2.toFixed(1)} ${y2.toFixed(1)}`; } },
    bat:  { d: () => curve("bat", "house", -14) },
    grid: { d: () => curve("grid", "house", 14) },
  };
  let flowReady = false;
  function initFlow() {
    let g = "";
    for (const [k, L] of Object.entries(LINES)) {
      g += `<path id="fp-${k}" class="fl-base" d="${L.d()}"/>`;
      g += `<g class="fl-dots" id="fd-${k}">` + [0, 1, 2].map((q) =>
        `<circle r="3"><animateMotion dur="3s" begin="${-q}s" repeatCount="indefinite" keyPoints="0;1" keyTimes="0;1" calcMode="linear"><mpath href="#fp-${k}"/></animateMotion></circle>`).join("") + "</g>";
    }
    for (const [k, n] of Object.entries(NODES)) {
      const C2 = 2 * Math.PI * (n.r - 1);
      g += `<g class="fl-node" id="fn-${k}" style="--c:${n.c}">
        <circle class="ring" cx="${n.x}" cy="${n.y}" r="${n.r}"/>
        ${n.ring ? `<circle class="soc" cx="${n.x}" cy="${n.y}" r="${n.r - 1}" stroke-dasharray="0 ${C2}" transform="rotate(-90 ${n.x} ${n.y})"/>` : ""}
        <circle class="bg" cx="${n.x}" cy="${n.y}" r="${n.r - 5}"/>
        <svg class="ico" x="${n.x - n.r * 0.21}" y="${n.y - n.r * 0.74}" width="${n.r * 0.42}" height="${n.r * 0.42}" viewBox="0 0 24 24"><use href="#${n.ico}"/></svg>
      </g>`;
    }
    $("#flow").setAttribute("viewBox", `0 0 ${VB.w} ${VB.h}`);
    $("#flow").innerHTML = g;
    $("#flowlbl").innerHTML = Object.entries(NODES).map(([k, n]) =>
      `<div class="flv" id="fv-${k}" style="left:${(n.x / VB.w) * 100}%;top:${((n.y + n.r * 0.2) / VB.h) * 100}%"><b></b><small></small></div>` +
      `<div class="fll${n.top ? " up" : ""}" style="left:${(n.x / VB.w) * 100}%;top:${((n.top ? n.y - n.r - 6 : n.y + n.r + 6) / VB.h) * 100}%">${esc(n.lbl)}</div>`).join("");
    flowReady = true;
  }
  // Fluss setzen: on, Richtung (false = von Quelle zum Haus bzw. zum Ziel), Leistung für die Geschwindigkeit
  function setLine(k, on, rev, watt, color) {
    const g = document.getElementById("fd-" + k), base = document.getElementById("fp-" + k);
    g.style.display = on ? "" : "none";
    base.classList.toggle("on", on);
    base.style.stroke = on ? color : "";
    g.style.fill = color;
    if (!on) return;
    const dur = Math.max(1.2, Math.min(5, 5 - Math.log10(Math.max(watt, 10)) * 1.15)).toFixed(1);
    const kp = rev ? "1;0" : "0;1";
    const sig = dur + kp;
    if (g.dataset.sig === sig) return;          // nichts geändert: Animation nicht neu starten
    g.dataset.sig = sig;
    g.querySelectorAll("animateMotion").forEach((a, q) => {
      a.setAttribute("dur", dur + "s"); a.setAttribute("keyPoints", kp); a.setAttribute("begin", (-q * dur / 3).toFixed(2) + "s");
    });
  }
  function setNode(k, val, sub, on, soc, color) {
    const n = NODES[k], el = document.getElementById("fn-" + k), lab = document.getElementById("fv-" + k);
    el.classList.toggle("on", !!on);
    el.style.setProperty("--c", color || n.c);
    if (n.ring) {
      const C2 = 2 * Math.PI * (n.r - 1), f = Math.max(0, Math.min(1, (soc || 0) / 100));
      el.querySelector(".soc").setAttribute("stroke-dasharray", `${(f * C2).toFixed(1)} ${C2.toFixed(1)}`);
    }
    lab.style.setProperty("--fs", (n.r / 44).toFixed(2));
    lab.children[0].textContent = val;
    lab.children[1].textContent = sub || "";
  }
  function drawFlow() {
    if (!flowReady) initFlow();
    const pv = v("pv") || 0, bkw = v("bkw") || 0, haus = v("haus") || 0, netz = v("netz") || 0, bat = v("bat") || 0, msa = v("msa") || 0;
    const TH = 15, gridC = Math.abs(netz) > TH ? (netz > 0 ? C.imp : C.exp) : C.house;
    setLine("pv", pv > TH, false, pv, C.pv);
    setLine("shed", bkw > 3, false, bkw, C.bkw);
    setLine("msa", Math.abs(msa) > 3, msa > 0, Math.abs(msa), C.msa);          // − laden: Garten → MSA
    setLine("bat", Math.abs(bat) > TH, bat < 0, Math.abs(bat), C.bat);         // + entladen: Batterie → Haus
    setLine("grid", Math.abs(netz) > TH, netz < 0, Math.abs(netz), gridC);     // + Bezug: Netz → Haus
    setNode("pv", kw(pv), "", pv > TH);
    setNode("shed", kw(bkw), "Hoymiles", bkw > 3);
    setNode("house", kw(haus), "Verbrauch", true);
    setNode("msa", nf(v("msa_soc"), 0) + " %", Math.abs(msa) > 3 ? (msa < 0 ? "lädt " : "entlädt ") + kw(Math.abs(msa)) : "bereit", Math.abs(msa) > 3, v("msa_soc"));
    setNode("bat", nf(v("soc"), 0) + " %", Math.abs(bat) > TH ? (bat < 0 ? "lädt " : "entlädt ") + kw(Math.abs(bat)) : "bereit", Math.abs(bat) > TH, v("soc"));
    setNode("grid", kw(Math.abs(netz)), Math.abs(netz) > TH ? (netz > 0 ? "Bezug" : "Einspeisung") : "kein Austausch", Math.abs(netz) > TH, null, gridC);
  }

  const ICO = (id) => `<svg viewBox="0 0 24 24"><use href="#${id}"/></svg>`;
  function drawStatus() {
    const pv = v("pv") || 0, bkw = v("bkw") || 0, netz = v("netz") || 0, bat = v("bat") || 0, msa = v("msa") || 0, haus = v("haus") || 0;
    const row = (id, c, title, sub, val) => `<div class="st" style="--c:${c}"><i>${ICO(id)}</i><div><b>${title}</b><small>${sub}</small></div><span>${val}</span></div>`;
    $("#status").innerHTML = [
      row("i-pv", C.pv, pv > 15 ? "Dach-PV erzeugt" : "Dach-PV ruht", `Generator A ${kw(v("pv_a"))} · B ${kw(v("pv_b"))}`, kw(pv)),
      row("i-shed", C.bkw, bkw > 3 ? "Balkonkraftwerk erzeugt" : "Balkonkraftwerk ruht", "Hoymiles im Gartenhaus", kw(bkw)),
      row("i-dhh", C.house, "Haus verbraucht", "laut RCT-Zähler", kw(haus)),
      row("i-bat", C.bat, Math.abs(bat) > 15 ? (bat < 0 ? "RCT-Batterie lädt" : "RCT-Batterie entlädt") : "RCT-Batterie bereit", `Ladestand ${nf(v("soc"), 0)} % · ${nf(v("bat_temp"))} °C`, Math.abs(bat) > 15 ? kw(Math.abs(bat)) : "–"),
      row("i-bat", C.msa, Math.abs(msa) > 3 ? (msa < 0 ? "MSA-Speicher lädt" : "MSA-Speicher entlädt") : "MSA-Speicher bereit", `Ladestand ${nf(v("msa_soc"), 0)} %`, Math.abs(msa) > 3 ? kw(Math.abs(msa)) : "–"),
      row("i-grid", Math.abs(netz) > 15 ? (netz > 0 ? C.imp : C.exp) : C.house, Math.abs(netz) > 15 ? (netz > 0 ? "Bezug aus dem Netz" : "Einspeisung ins Netz") : "Kein Netzaustausch", "am Netzanschlusspunkt", Math.abs(netz) > 15 ? kw(Math.abs(netz)) : "–"),
    ].join("");
  }

  function tile(lbl, val, unit, c, sub) {
    return `<div class="t" style="--c:${c}"><span>${lbl}</span><b>${val}${unit ? `<small>${unit}</small>` : ""}</b>${sub ? `<em>${sub}</em>` : ""}</div>`;
  }
  function sums(rows) {
    const s = {}; for (const r of rows) for (const k in r) s[k] = (s[k] || 0) + (r[k] || 0);
    s.pv = s.pv_a == null && s.pv_b == null ? null : (s.pv_a || 0) + (s.pv_b || 0);
    s.aut = s.haus ? 1 - (s.netz_bezug || 0) / s.haus : null;
    s.eig = s.pv ? 1 - (s.netz_einspeisung || 0) / s.pv : null;
    return s;
  }
  function drawToday() {
    const d = DAILY[iso(new Date())] || {}, s = sums([d]);
    $("#today").innerHTML = [
      tile("Dach-PV heute", kwh(s.pv), "kWh", C.pv),
      tile("BKW heute", kwh(d.bkw, 2), "kWh", C.bkw),
      tile("Verbrauch heute", kwh(d.haus), "kWh", C.house),
      tile("Autarkie heute", pct(s.aut), "", C.bat),
      tile("Einspeisung", kwh(d.netz_einspeisung), "kWh", C.exp),
      tile("Netzbezug", kwh(d.netz_bezug), "kWh", C.imp),
    ].join("");
  }

  // ---- Tagesablauf aus der Tageskurve
  function events(d) {
    const s = d.series || {}, out = [];
    const track = (key, classify, labels, color) => {
      const t = (s[key] || {}).t || [], val = (s[key] || {}).v || [];
      let cur = null, cand = null, n = 0;
      for (let i = 0; i < t.length; i++) {
        const st = classify(val[i]);
        if (st === cur) { cand = null; n = 0; continue; }
        if (st === cand) n++; else { cand = st; n = 1; }
        if (n >= (d.res === "Stunde" ? 1 : 2) || cur === null) {
          const at = t[i - (n - 1)] ?? t[i];
          if (cur !== null && labels[st]) out.push({ t: at, txt: labels[st], c: typeof color === "function" ? color(st) : color });
          else if (cur === null && labels[st] && !["off", "idle", "zero"].includes(st)) out.push({ t: at, txt: labels[st], c: typeof color === "function" ? color(st) : color, first: true });
          cur = st; cand = null; n = 0;
        }
      }
    };
    track("pv", (x) => (x > 30 ? "on" : "off"), { on: "Dach-PV startet", off: "Dach-PV aus" }, C.pv);
    track("bkw", (x) => (x > 5 ? "on" : "off"), { on: "Balkonkraftwerk startet", off: "Balkonkraftwerk aus" }, C.bkw);
    track("bat", (x) => (x < -60 ? "ch" : x > 60 ? "dis" : "idle"), { ch: "RCT-Batterie beginnt zu laden", dis: "RCT-Batterie entlädt", idle: "RCT-Batterie ruht" }, C.bat);
    track("msa", (x) => (x < -10 ? "ch" : x > 10 ? "dis" : "idle"), { ch: "MSA-Speicher lädt", dis: "MSA-Speicher entlädt", idle: "MSA-Speicher ruht" }, C.msa);
    track("netz", (x) => (x < -60 ? "exp" : x > 60 ? "imp" : "zero"), { exp: "Einspeisung beginnt", imp: "Netzbezug beginnt", zero: "kein Netzaustausch" }, (st) => (st === "exp" ? C.exp : st === "imp" ? C.imp : C.house));
    const soc = (s.soc || {}).v || [], sot = (s.soc || {}).t || [];
    const full = soc.findIndex((x) => x >= 96); if (full >= 0) out.push({ t: sot[full], txt: "RCT-Batterie voll", c: C.bat });
    return out.sort((a, b) => a.t - b.t);
  }
  function eventsHtml(ev) {
    if (!ev.length) return '<div class="ev none">Noch keine Ereignisse an diesem Tag.</div>';
    const hm = (t) => new Date(t * 1000).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
    return ev.map((e) => `<div class="ev" style="--c:${e.c}"><time>${hm(e.t)}</time><i></i><span>${esc(e.txt)}</span></div>`).join("");
  }

  /* ------------------------------------------------------------ Diagramme */
  const charts = {};
  const fmtD = (tpl) => uPlot.fmtDate(tpl, { MMM: MON });
  const F = { hm: fmtD("{HH}:{mm}"), dm: fmtD("{DD}.{MM}."), my: fmtD("{MMM} {YY}"), full: fmtD("{DD}.{MM}.{YYYY} {HH}:{mm}") };
  const FONT = "12px system-ui, -apple-system, sans-serif";
  const mctx = document.createElement("canvas").getContext("2d");
  // Achsenbreite nach der längsten Beschriftung (nichts wird abgeschnitten)
  const autoSize = (u, values) => { mctx.font = FONT; const w = Math.max(0, ...(values || []).map((t) => mctx.measureText(String(t ?? "")).width)); return Math.ceil(w) + 14; };
  function axisBase() {
    const mut = css("--mut"), grid = css("--grid");
    return { stroke: mut, grid: { stroke: grid, width: 1 }, ticks: { stroke: grid, width: 1, size: 4 }, font: FONT };
  }
  function sizeOf(el, h) { const w = el.clientWidth || el.parentNode.clientWidth || 600; return { width: w, height: w < 500 ? Math.round(h * 0.8) : h }; }
  function legendBox(el) {
    let box = el.nextElementSibling;
    if (!box || !box.classList.contains("lg2")) { box = document.createElement("div"); box.className = "lg2"; el.after(box); }
    return box;
  }
  function near(arr, i) { for (let k = 0; k <= 4; k++) { if (arr[i - k] != null) return arr[i - k]; if (arr[i + k] != null) return arr[i + k]; } return null; }
  function legendPlugin(box, items) {
    return { hooks: {
      init: (u) => {
        box.innerHTML = '<div class="lgt"></div>' + items.map((it, k) => `<button class="lgi" data-i="${k + 1}"><i class="sw ${it.kind}" style="--c:${it.color}"></i><span class="nm">${esc(it.label)}</span><b class="vl"></b></button>`).join("");
        box.querySelectorAll(".lgi").forEach((b) => b.addEventListener("click", () => { const i = +b.dataset.i, on = !u.series[i].show; u.setSeries(i, { show: on }); b.classList.toggle("off", !on); }));
      },
      setCursor: (u) => {
        const idx = u.cursor.idx;
        box.querySelector(".lgt").textContent = idx == null ? "" : items.fmtX(u.data[0][idx]);
        box.querySelectorAll(".lgi").forEach((b) => { const i = +b.dataset.i, x = idx == null ? null : near(u.data[i], idx); b.querySelector(".vl").textContent = x == null ? "" : items[i - 1].fmt(x); });
      },
    } };
  }
  // gruppierte Balken selbst zeichnen (x = Index 0..n-1)
  function groupedBars(colors) {
    return { hooks: { draw: (u) => {
      const ctx = u.ctx, n = colors.length, len = u.data[0].length;
      const slot = Math.abs(u.valToPos(1, "x", true) - u.valToPos(0, "x", true)) || u.bbox.width;
      const bw = Math.max(2, Math.min(28 * devicePixelRatio, (slot * 0.78) / n)), gap = Math.min(3 * devicePixelRatio, bw * 0.15);
      ctx.save(); ctx.beginPath(); ctx.rect(u.bbox.left, u.bbox.top, u.bbox.width, u.bbox.height); ctx.clip();
      for (let k = 0; k < n; k++) {
        if (!u.series[k + 1].show) continue;
        ctx.fillStyle = colors[k];
        for (let i = 0; i < len; i++) {
          const val = u.data[k + 1][i]; if (val == null) continue;
          const xc = u.valToPos(u.data[0][i], "x", true) + (k - (n - 1) / 2) * bw;
          const y0 = u.valToPos(0, "y", true), y1 = u.valToPos(val, "y", true);
          const r = Math.min(3 * devicePixelRatio, (bw - gap) / 2), x = xc - (bw - gap) / 2, w = bw - gap, h = y0 - y1;
          ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y1, w, h, [r, r, 0, 0]) : ctx.rect(x, y1, w, h); ctx.fill();
        }
      }
      ctx.restore();
    } } };
  }
  function barChart(key, el, groups, ser, fmtLabel, axisLabel) {
    const xs = groups.map((_, i) => i), ax = axisBase();
    const data = [xs, ...ser.map((s) => groups.map((g) => g.s[s.k] ?? null))];
    const items = ser.map((s) => ({ label: s.label, color: s.color, kind: "area", fmt: (x) => nf(x, x >= 100 ? 0 : 1) + " kWh" }));
    items.fmtX = (i) => groups[i] ? groups[i].label : "";
    mount(key, el, {
      h: 340, cursor: { points: { show: false }, drag: { x: false }, x: false, y: false }, extraPlugins: [groupedBars(ser.map((s) => s.color))],
      series: [{}, ...ser.map(() => ({ paths: () => null, points: { show: false }, width: 0 }))],
      scales: { x: { time: false, range: () => [-0.6, xs.length - 0.4] }, y: { range: (u, a, b) => [0, (b || 1) * 1.1] } },
      axes: [{ ...ax, splits: () => xs, values: (u, sp) => { mctx.font = FONT;
          const slot = u.bbox.width / devicePixelRatio / Math.max(1, groups.length);
          const labs = sp.map((i) => axisLabel(groups[i]) || "");
          const need = Math.max(...labs.map((l) => mctx.measureText(l).width)) + 10;
          const every = Math.max(1, Math.ceil(need / slot));
          return labs.map((l, i) => (i % every ? "" : l)); }, size: 30, grid: { show: false } },
        { ...ax, values: (u, sp) => sp.map((x) => nf(x, 0) + " kWh"), size: autoSize }],
    }, data, items);
  }

  function mount(key, el, opts, data, items) {
    if (charts[key]) charts[key].destroy();
    el.innerHTML = "";
    const h = opts.h || 400;
    charts[key] = new uPlot({ ...opts, legend: { show: false }, plugins: [legendPlugin(legendBox(el), items), ...(opts.extraPlugins || [])], ...sizeOf(el, h) }, data, el);
    charts[key]._el = el; charts[key]._h = h; charts[key]._redraw = () => mount(key, el, opts, data, items);
  }
  function resizeCharts() { for (const c of Object.values(charts)) if (c._el.offsetParent) c.setSize(sizeOf(c._el, c._h)); }
  addEventListener("resize", () => { clearTimeout(resizeCharts._t); resizeCharts._t = setTimeout(resizeCharts, 120); });
  const redraws = {};
  function redrawCharts() { for (const f of Object.values(redraws)) f(); }
  const bars = (al, size = 0.2) => uPlot.paths.bars({ size: [size, 28], align: al, gap: 1 });
  const msg = (el, t) => { el.innerHTML = `<div class="msg">${t}</div>`; };

  // ---- Tageskurve (Live-Tag und Tag-Reiter)
  function drawDayChart(el, key, d, keys) {
    const s = d.series || {};
    const defs = {
      pv: { label: "Dach-PV", color: C.pv, kind: "area", fill: "rgba(245,165,36,.25)", scale: "kW" },
      bkw: { label: "Balkonkraftwerk", color: C.bkw, kind: "area", fill: "rgba(132,204,22,.22)", scale: "kW" },
      haus: { label: "Verbrauch", color: css("--text") || "#ccc", kind: "line", scale: "kW" },
      netz: { label: "Netz", color: C.exp, kind: "line", scale: "kW" },
      bat: { label: "RCT-Batterie", color: C.bat, kind: "line", scale: "kW" },
      msa: { label: "MSA-Speicher", color: C.msa, kind: "line", scale: "kW" },
      soc: { label: "Ladestand RCT", color: C.bat, kind: "dash", scale: "%" },
      msa_soc: { label: "Ladestand MSA", color: C.msa, kind: "dot", scale: "%" },
    };
    const ks = keys.filter((k) => s[k] && s[k].t.length);
    if (!ks.length) { msg(el, "Für diesen Tag liegen keine Verlaufsdaten vor (Tageskurven ab 31.10.2024)."); legendBox(el).innerHTML = ""; return; }
    const data = uPlot.join(ks.map((k) => [s[k].t, defs[k].scale === "kW" ? s[k].v.map((x) => x / 1000) : s[k].v]));
    const items = ks.map((k) => ({ ...defs[k], fmt: defs[k].scale === "kW" ? (x) => nf(x, 2) + " kW" : (x) => nf(x, 0) + " %" }));
    items.fmtX = (t) => F.full(new Date(t * 1000));
    const sp = uPlot.paths.spline(), ax = axisBase();
    const series = [{}].concat(ks.map((k) => { const df = defs[k];
      return { scale: df.scale, stroke: df.color, width: df.kind === "area" ? 1.2 : 1.8, fill: df.fill, dash: df.kind === "dash" ? [6, 4] : df.kind === "dot" ? [2, 4] : undefined, paths: sp, spanGaps: true, points: { show: false } }; }));
    const day0 = new Date(d.date + "T00:00:00").getTime() / 1000;
    mount(key, el, {
      h: 380, series, cursor: { drag: { x: true, y: false }, points: { size: 5 } },
      scales: { x: { time: true, range: () => [day0, day0 + 86400] }, "%": { range: [0, 100] } },
      axes: [{ ...ax, values: (u, sp) => sp.map((x) => F.hm(new Date(x * 1000))), space: 60, size: 34 },
        { ...ax, scale: "kW", values: (u, sp) => sp.map((x) => nf(x, Math.abs(x % 1) > 1e-9 ? 1 : 0) + " kW"), size: autoSize },
        ...(ks.some((k) => defs[k].scale === "%") ? [{ ...ax, scale: "%", side: 1, grid: { show: false }, values: (u, sp) => sp.map((x) => x + " %"), size: autoSize }] : [])],
    }, data, items);
  }

  // ---- Tag-Reiter
  let DAY = new Date();
  const dpick = $("#dpick");
  dpick.min = RCT_START; dpick.max = iso(new Date());
  $("#dprev").addEventListener("click", () => { DAY.setDate(DAY.getDate() - 1); loadDay(); });
  $("#dnext").addEventListener("click", () => { DAY.setDate(DAY.getDate() + 1); loadDay(); });
  $("#dtoday").addEventListener("click", () => { DAY = new Date(); loadDay(); });
  dpick.addEventListener("change", () => { if (dpick.value) { DAY = new Date(dpick.value + "T12:00:00"); loadDay(); } });
  async function loadDay() {
    const today = new Date(); if (DAY > today) DAY = new Date(today);
    const ds = iso(DAY); dpick.value = ds;
    $("#dnext").disabled = ds >= iso(today); $("#dprev").disabled = ds <= RCT_START;
    const el = $("#daychart"); if (!charts.day) msg(el, "Lade Tagesverlauf …");
    try {
      await daily();
      const r = DAILY[ds] || {}, s = sums([r]);
      $("#daytiles").innerHTML = [
        tile("Dach-PV", kwh(s.pv), "kWh", C.pv, r.pv_a != null ? `A ${kwh(r.pv_a)} · B ${kwh(r.pv_b)}` : ""),
        tile("Balkonkraftwerk", kwh(r.bkw, 2), "kWh", C.bkw),
        tile("Verbrauch", kwh(r.haus), "kWh", C.house),
        tile("Autarkie", pct(s.aut), "", C.bat, "Eigenverbrauch " + pct(s.eig)),
        tile("Einspeisung", kwh(r.netz_einspeisung), "kWh", C.exp),
        tile("Netzbezug", kwh(r.netz_bezug), "kWh", C.imp),
      ].join("");
      const d = await get("/api/day?date=" + ds);
      redraws.day = () => drawDayChart(el, "day", d, ["pv", "bkw", "haus", "netz", "bat", "msa", "soc", "msa_soc"]);
      redraws.day();
      $("#daycap").textContent = (d.res === "5min" ? "5-Minuten-Mittel" : "Stundenmittel") + ". Links Leistung in kW, rechts Ladestand in %. Netz: positiv = Bezug, negativ = Einspeisung. Speicher: positiv = Entladen, negativ = Laden. Ins Diagramm tippen zeigt die Werte, Legende antippen blendet Linien aus.";
      $("#dayevents").innerHTML = eventsHtml(events(d));
    } catch (e) { msg(el, "Tagesverlauf gerade nicht verfügbar."); }
  }

  /* ------------------------------------------------------------ Historie je Anlage */
  const SYS = {
    rct: { start: RCT_START, series: [
      { k: "pv", label: "PV-Erzeugung", color: C.pv }, { k: "haus", label: "Verbrauch", color: C.house },
      { k: "netz_einspeisung", label: "Einspeisung", color: C.exp }, { k: "netz_bezug", label: "Netzbezug", color: C.imp }],
      tiles: (s) => [tile("PV-Erzeugung", kwh(s.pv), "kWh", C.pv, `A ${kwh(s.pv_a)} · B ${kwh(s.pv_b)}`), tile("Verbrauch", kwh(s.haus), "kWh", C.house),
        tile("Autarkie", pct(s.aut), "", C.bat), tile("Eigenverbrauch", pct(s.eig), "", C.pv),
        tile("Einspeisung", kwh(s.netz_einspeisung), "kWh", C.exp), tile("Netzbezug", kwh(s.netz_bezug), "kWh", C.imp)],
      cols: [["PV", (s) => s.pv], ["Verbrauch", (s) => s.haus], ["Einspeisung", (s) => s.netz_einspeisung], ["Bezug", (s) => s.netz_bezug], ["Autarkie", (s) => s.aut, "%"], ["Eigenverbr.", (s) => s.eig, "%"]] },
    bkw: { start: BKW_START, series: [
      { k: "bkw", label: "Ertrag (Hoymiles)", color: C.bkw }, { k: "msa_laden", label: "MSA geladen", color: C.msa }, { k: "msa_entladen", label: "MSA entladen", color: "#0e7490" }],
      tiles: (s) => [tile("Ertrag", kwh(s.bkw), "kWh", C.bkw), tile("MSA geladen", kwh(s.msa_laden), "kWh", C.msa),
        tile("MSA entladen", kwh(s.msa_entladen), "kWh", "#0e7490"), tile("Speicher-Wirkungsgrad", pct(s.msa_laden ? s.msa_entladen / s.msa_laden : null), "", C.msa)],
      cols: [["Ertrag", (s) => s.bkw], ["MSA geladen", (s) => s.msa_laden], ["MSA entladen", (s) => s.msa_entladen]] },
  };
  const HS = {};
  function initHist(sys) {
    const box = $(`.hist[data-sys="${sys}"]`);
    box.innerHTML = `<div class="nav"><div class="seg"><button data-v="m">Monat</button><button data-v="y">Jahr</button><button data-v="a">Gesamt</button></div>
      <button class="nb" data-nav="-1" aria-label="Zurück">‹</button><b class="hlabel"></b><button class="nb" data-nav="1" aria-label="Weiter">›</button></div>
      <div class="tiles"></div><div class="panel"><div class="chart"></div></div><div class="panel tblw"><table class="tbl"></table></div>`;
    const now = new Date();
    HS[sys] = { mode: "y", y: now.getFullYear(), m: now.getMonth() };
    box.querySelectorAll(".seg button").forEach((b) => b.addEventListener("click", () => { HS[sys].mode = b.dataset.v; drawHist(sys); }));
    box.querySelectorAll("[data-nav]").forEach((b) => b.addEventListener("click", () => {
      const st = HS[sys], dir = +b.dataset.nav;
      if (st.mode === "m") { st.m += dir; if (st.m < 0) { st.m = 11; st.y--; } if (st.m > 11) { st.m = 0; st.y++; } } else st.y += dir;
      drawHist(sys);
    }));
    msg(box.querySelector(".chart"), "Lade Historie …");
    daily().then(() => { redraws["h" + sys] = () => drawHist(sys); drawHist(sys); }).catch(() => msg(box.querySelector(".chart"), "Historie gerade nicht verfügbar."));
  }
  function drawHist(sys) {
    const cfg = SYS[sys], st = HS[sys], box = $(`.hist[data-sys="${sys}"]`), now = new Date();
    const startY = +cfg.start.slice(0, 4), startM = +cfg.start.slice(5, 7) - 1;
    if (st.y < startY || (st.mode === "m" && st.y === startY && st.m < startM)) { st.y = startY; st.m = startM; }
    if (st.y > now.getFullYear() || (st.mode === "m" && st.y === now.getFullYear() && st.m > now.getMonth())) { st.y = now.getFullYear(); st.m = now.getMonth(); }
    box.querySelectorAll(".seg button").forEach((b) => b.classList.toggle("on", b.dataset.v === st.mode));
    const prev = box.querySelector('[data-nav="-1"]'), next = box.querySelector('[data-nav="1"]');
    const days = Object.keys(DAILY).filter((d) => d >= cfg.start).sort();
    let groups;  // [{label, x(ts), rows:[]}]
    if (st.mode === "m") {
      const pre = `${st.y}-${String(st.m + 1).padStart(2, "0")}`;
      groups = days.filter((d) => d.startsWith(pre)).map((d) => ({ label: d.slice(8, 10) + "." + d.slice(5, 7) + ".", x: new Date(d + "T12:00:00") / 1000, rows: [DAILY[d]] }));
      box.querySelector(".hlabel").textContent = MONL[st.m] + " " + st.y;
      prev.disabled = st.y === startY && st.m === startM; next.disabled = st.y === now.getFullYear() && st.m === now.getMonth();
    } else if (st.mode === "y") {
      groups = [];
      for (let m = 0; m < 12; m++) {
        const pre = `${st.y}-${String(m + 1).padStart(2, "0")}`, rows = days.filter((d) => d.startsWith(pre)).map((d) => DAILY[d]);
        if (rows.length) groups.push({ label: MONL[m], x: new Date(st.y, m, 15) / 1000, rows });
      }
      box.querySelector(".hlabel").textContent = String(st.y);
      prev.disabled = st.y <= startY; next.disabled = st.y >= now.getFullYear();
    } else {
      groups = [];
      for (let y = startY; y <= now.getFullYear(); y++) {
        const rows = days.filter((d) => d.startsWith(y + "-")).map((d) => DAILY[d]);
        if (rows.length) groups.push({ label: String(y), x: new Date(y, 6, 1) / 1000, rows });
      }
      box.querySelector(".hlabel").textContent = "seit " + cfg.start.split("-").reverse().join(".");
      prev.disabled = next.disabled = true;
    }
    groups.forEach((g) => (g.s = sums(g.rows)));
    const total = sums(groups.flatMap((g) => g.rows));
    box.querySelector(".tiles").innerHTML = cfg.tiles(total).join("");
    const el = box.querySelector(".chart");
    if (!groups.length) { msg(el, "Keine Daten in diesem Zeitraum."); box.querySelector(".tbl").innerHTML = ""; return; }
    barChart("h" + sys, el, groups, cfg.series, null, (g) => (st.mode === "y" ? g.label.slice(0, 3) : st.mode === "m" ? g.label.slice(0, 2) : g.label));
    // Tabelle
    const cols = cfg.cols;
    const cell = (c, s) => (c[2] === "%" ? pct(c[1](s)) : kwh(c[1](s)));
    box.querySelector(".tbl").innerHTML = `<thead><tr><th>${st.mode === "m" ? "Tag" : st.mode === "y" ? "Monat" : "Jahr"}</th>${cols.map((c) => `<th>${c[0]}${c[2] ? "" : " (kWh)"}</th>`).join("")}</tr></thead><tbody>` +
      groups.slice().reverse().map((g) => `<tr><td>${g.label}</td>${cols.map((c) => `<td>${cell(c, g.s)}</td>`).join("")}</tr>`).join("") +
      `<tr class="sum"><td>Summe</td>${cols.map((c) => `<td>${cell(c, total)}</td>`).join("")}</tr></tbody>`;
  }

  /* ------------------------------------------------------------ Speicher */
  let SDAYS = "7", speicherTiles = null;
  $$("#sdays button").forEach((b) => b.addEventListener("click", () => { SDAYS = b.dataset.v; loadSoc(); }));
  async function loadSpeicher() {
    const t = () => {
      $("#battiles").innerHTML = [
        tile("RCT Ladestand", nf(v("soc"), 0), "%", C.bat, v("bat_status") ? "Status: " + esc(v("bat_status")) : ""),
        tile("RCT Gesundheit", nf(v("bat_soh"), 0), "%", C.bat),
        tile("RCT Zyklen", nf(v("bat_cycles"), 0), "", C.bat),
        tile("RCT Temperatur", nf(v("bat_temp")), "°C", C.bat),
        tile("MSA Ladestand", nf(v("msa_soc"), 0), "%", C.msa, v("msa_state") ? "Status: " + esc(v("msa_state")) : ""),
        tile("MSA Temperatur", nf(v("msa_temp")), "°C", C.msa),
      ].join("");
    };
    t(); speicherTiles = t;
    loadSoc();
    const el = $("#batchart");
    msg(el, "Lade Speicherdaten …");
    await daily();
    redraws.bat = () => drawBatMonthly(el); redraws.bat();
  }
  async function loadSoc() {
    $$("#sdays button").forEach((b) => b.classList.toggle("on", b.dataset.v === SDAYS));
    const el = $("#socchart");
    if (!charts.soc) msg(el, "Lade Ladestand …");
    try {
      const d = await get("/api/hours?days=" + SDAYS), s = d.series;
      const ks = ["soc", "msa_soc"].filter((k) => s[k] && s[k].t.length);
      if (!ks.length) { msg(el, "Keine Daten."); return; }
      const data = uPlot.join(ks.map((k) => [s[k].t, s[k].v]));
      const defs = { soc: { label: "Ladestand RCT-Batterie", color: C.bat, kind: "line" }, msa_soc: { label: "Ladestand MSA-Speicher", color: C.msa, kind: "line" } };
      const items = ks.map((k) => ({ ...defs[k], fmt: (x) => nf(x, 0) + " %" }));
      items.fmtX = (t) => F.full(new Date(t * 1000));
      const ax = axisBase();
      redraws.soc = () => mount("soc", el, {
        h: 320, series: [{}, ...ks.map((k) => ({ stroke: defs[k].color, width: 1.6, paths: uPlot.paths.linear(), spanGaps: true, points: { show: false }, fill: k === "soc" ? "rgba(34,197,94,.12)" : undefined }))],
        cursor: { drag: { x: true, y: false } }, scales: { x: { time: true }, y: { range: [0, 100] } },
        axes: [{ ...ax, values: (u, sp) => sp.map((x) => (SDAYS === "7" ? F.dm(new Date(x * 1000)) + "\n" + F.hm(new Date(x * 1000)) : F.dm(new Date(x * 1000)))), space: 70, size: 44 },
          { ...ax, values: (u, sp) => sp.map((x) => x + " %"), size: autoSize }],
      }, data, items);
      redraws.soc();
    } catch (e) { msg(el, "Ladestand gerade nicht verfügbar."); }
  }
  function drawBatMonthly(el) {
    const m = new Map();
    for (const d of Object.keys(DAILY).filter((d) => d >= "2024-10-31").sort()) {
      const k = d.slice(0, 7), r = DAILY[d], a = m.get(k) || { bat_laden: 0, bat_entladen: 0, msa_laden: 0, msa_entladen: 0 };
      for (const f in a) a[f] += r[f] || 0; m.set(k, a);
    }
    const groups = [...m.keys()].map((k) => ({ label: MON[+k.slice(5, 7) - 1] + " " + k.slice(2, 4), s: m.get(k) }));
    const ser = [{ k: "bat_laden", label: "RCT geladen", color: C.bat }, { k: "bat_entladen", label: "RCT entladen", color: "#15803d" },
      { k: "msa_laden", label: "MSA geladen", color: C.msa }, { k: "msa_entladen", label: "MSA entladen", color: "#0e7490" }];
    barChart("bat", el, groups, ser, null, (g) => g.label);
  }

  /* ------------------------------------------------------------ Start */
  show(location.hash.slice(1));
  poll(); pollToday();
})();
