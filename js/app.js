window.addEventListener("error", (e) => {
  const msg = escapeText(e.message || "Script error");
  document.body.insertAdjacentHTML(
    "afterbegin",
    `<div style="position:fixed;inset:auto 8px 8px;z-index:9999;background:#5a1c20;color:#fff;padding:10px 12px;border-radius:10px;font-size:12px;border:1px solid rgba(247,207,166,0.35);">ERR: ${msg}</div>`
  );
});
window.addEventListener("unhandledrejection", (e) => {
  const reason = escapeText(e.reason?.message || e.reason || "Promise rejection");
  document.body.insertAdjacentHTML(
    "afterbegin",
    `<div style="position:fixed;inset:auto 8px 64px;z-index:9999;background:#5a1c20;color:#fff;padding:10px 12px;border-radius:10px;font-size:12px;border:1px solid rgba(247,207,166,0.35);">REJ: ${reason}</div>`
  );
});

import { APP_CONFIG } from "../config.js";
import { t } from "./i18n.js";
import { supabase, api, subscribeRealtime } from "./supabaseClient.js";
import { buildRandomGroups, buildGroupMatches, computeStandings, buildKnockoutMatches } from "./tournament.js";
import { computeMatchDecimalOdds, computeTournamentWinnerOdds } from "./odds.js";

const state = {
  lang: localStorage.getItem("oche_lang") || APP_CONFIG.defaultLang,
  pin: sessionStorage.getItem("oche_admin_pin") || "",
  isAdmin: false,
  audienceMode: false,
  players: [],
  tournaments: [],
  enrolled: [],
  matches: [],
  activeTourId: null,
  activeTab: "tournament",
  openPlayerStatsIds: new Set(),
  showAllPlayerCols: false
};

const playerMap = () => new Map(state.players.map(p => [p.id, p]));
const currentTour = () => state.tournaments.find(x => x.id === state.activeTourId) || state.tournaments[0] || null;

const fmtPct = (v) => Number.isFinite(Number(v)) ? `${(Number(v) * 100).toFixed(1)}%` : "—";
const fmtOdds = (v) => Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v).toFixed(2) : "—";

function escapeText(v = "") {
  return String(v).replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));
}

function formatPlayerLabel(player, fallback = "TBD") {
  if (!player) return `<span class="player-nick">${escapeText(fallback)}</span>`;
  const nick = (player.nickname || "").trim();
  const name = (player.name || "").trim();
  if (nick && name) {
    return `<span class="player-nick">"${escapeText(nick)}"</span> <span class="player-name">(${escapeText(name)})</span>`;
  }
  if (nick) return `<span class="player-nick">"${escapeText(nick)}"</span>`;
  return `<span class="player-nick">${escapeText(name || fallback)}</span>`;
}

function formatPlayerStacked(player, fallback = "TBD") {
  if (!player) return `<span class="player-nick">${escapeText(fallback)}</span>`;
  const nick = (player.nickname || "").trim();
  const name = (player.name || "").trim();
  if (nick && name) {
    return `<div class="player-nick">"${escapeText(nick)}"</div><div class="player-name">${escapeText(name)}</div>`;
  }
  if (nick) return `<div class="player-nick">"${escapeText(nick)}"</div>`;
  return `<div class="player-nick">${escapeText(name || fallback)}</div>`;
}

function notifyError(err) {
  const text = err?.message || String(err || "Okänt fel");
  console.error("OCHE_API_ERROR:", err);
  const banner = document.createElement("div");
  banner.style.cssText = "position:fixed;inset:auto 8px 120px;z-index:9999;background:#5a1c20;color:#fff;padding:10px 12px;border-radius:10px;font-size:12px;border:1px solid rgba(247,207,166,0.35);";
  banner.textContent = `API: ${text}`;
  document.body.appendChild(banner);
  setTimeout(() => banner.remove(), 5000);
}

const scrollSnapshot = new Map();

function captureScroll(selector = ".table-wrap") {
  scrollSnapshot.clear();
  document.querySelectorAll(selector).forEach((el, idx) => {
    scrollSnapshot.set(el.id || `wrap-${idx}`, {
      left: el.scrollLeft,
      top: el.scrollTop
    });
  });
}

function restoreScroll(selector = ".table-wrap") {
  requestAnimationFrame(() => {
    document.querySelectorAll(selector).forEach((el, idx) => {
      const saved = scrollSnapshot.get(el.id || `wrap-${idx}`);
      if (!saved) return;
      el.scrollLeft = saved.left;
      el.scrollTop = saved.top;
    });
  });
}

function applyLang() {
  document.documentElement.lang = state.lang;
  document.getElementById("btnLang").textContent = state.lang === "sv" ? "EN" : "SV";
  document.querySelectorAll("[data-i18n]").forEach(el => {
    el.textContent = t(state.lang, el.dataset.i18n);
  });
}

async function loadAll({ preserveScroll = true } = {}) {
  if (preserveScroll) captureScroll();

  const [{ data: players, error: pErr }, { data: tours, error: tErr }] = await Promise.all([
    supabase.from("players").select("*").order("name"),
    supabase.from("tournaments").select("*").order("created_at", { ascending: false })
  ]);
  if (pErr) notifyError(pErr);
  if (tErr) notifyError(tErr);
  state.players = players || [];
  state.tournaments = tours || [];

  const urlSlug = new URLSearchParams(location.search).get("t");
  const matched = urlSlug ? state.tournaments.find(x => x.slug === urlSlug) : null;
  if (!state.activeTourId || !state.tournaments.some(x => x.id === state.activeTourId)) {
    state.activeTourId = matched?.id || state.tournaments[0]?.id || null;
  }

  if (state.activeTourId) {
    const [{ data: enrolled, error: eErr }, { data: matches, error: mErr }] = await Promise.all([
      supabase.from("tournament_players").select("*").eq("tournament_id", state.activeTourId),
      supabase.from("matches").select("*").eq("tournament_id", state.activeTourId).order("round_order")
    ]);
    if (eErr) notifyError(eErr);
    if (mErr) notifyError(mErr);
    state.enrolled = enrolled || [];
    state.matches = matches || [];
  } else {
    state.enrolled = [];
    state.matches = [];
  }

  render();
  if (preserveScroll) restoreScroll();
}

let realtimeTimer = null;
function scheduleRealtimeReload() {
  clearTimeout(realtimeTimer);
  realtimeTimer = setTimeout(() => {
    loadAll({ preserveScroll: true });
  }, 180);
}

function render() {
  applyLang();
  document.querySelectorAll(".admin-only").forEach(el => el.classList.toggle("hidden", !state.isAdmin));

  const sel = document.getElementById("tourSelect");
  sel.innerHTML = state.tournaments.map(tr =>
    `<option value="${escapeText(tr.id)}" ${tr.id === state.activeTourId ? "selected" : ""}>${escapeText(tr.name)}</option>`
  ).join("");

  renderTournamentView();
  renderPlayersView();
  if (state.isAdmin) renderHubView();
}

function renderTournamentView() {
  const host = document.getElementById("view-tournament");
  const tour = currentTour();
  if (!tour) {
    host.innerHTML = `<div class="card"><p>${escapeText(t(state.lang, "hubSubtitle"))}</p></div>`;
    return;
  }

  const pMap = playerMap();
  const enrolledPlayers = state.enrolled.map(e => pMap.get(e.player_id)).filter(Boolean);
  const settings = tour.settings || {};
  const oddsBoard = settings.oddsEnabled !== false
    ? computeTournamentWinnerOdds(enrolledPlayers, state.matches, settings)
    : [];

  const groupCards = (tour.groups || []).map(g => {
    const rows = computeStandings(g.playerIds || [], state.matches);
    return `
      <div class="group-card">
        <h4>${escapeText(t(state.lang, "groupsTitle"))} ${escapeText(g.name)}</h4>
        <div class="table-wrap">
          <table>
            <thead><tr><th>#</th><th>${escapeText(t(state.lang, "name"))}</th><th>Pts</th><th>+/-</th></tr></thead>
            <tbody>
              ${rows.map((r, i) => `
                <tr>
                  <td>${i + 1}</td>
                  <td>${formatPlayerStacked(pMap.get(r.playerId), "?")}</td>
                  <td>${r.pts}</td>
                  <td>${r.diff >= 0 ? `+${r.diff}` : r.diff}</td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      </div>`;
  }).join("");

  const matchRows = state.matches.map(m => {
    const a = pMap.get(m.player_a_id);
    const b = pMap.get(m.player_b_id);
    let oddsBadge = "";
    if (settings.oddsEnabled !== false && a && b) {
      const o = computeMatchDecimalOdds(a, b, enrolledPlayers, state.matches, settings);
      oddsBadge = `<span class="badge">${fmtOdds(o.oddsA)} / ${fmtOdds(o.oddsB)}</span>`;
    }
    return `
      <div class="match-row">
        <div>
          <span class="badge">${escapeText(m.stage.toUpperCase())}${m.group_name ? ` ${escapeText(m.group_name)}` : ""}</span>
          ${formatPlayerLabel(a, "TBD")} <span class="hint">vs</span> ${formatPlayerLabel(b, "TBD")}
          ${oddsBadge}
        </div>
        <div class="score-inputs">
          <input type="number" min="0" data-match-a="${escapeText(m.id)}" value="${m.legs_a}" ${state.isAdmin ? "" : "disabled"} />
          <span>-</span>
          <input type="number" min="0" data-match-b="${escapeText(m.id)}" value="${m.legs_b}" ${state.isAdmin ? "" : "disabled"} />
          ${state.isAdmin ? `<button type="button" class="btn" data-save-match="${escapeText(m.id)}">${escapeText(t(state.lang, "save"))}</button>` : ""}
        </div>
      </div>`;
  }).join("");

  host.innerHTML = `
    <div class="grid-2" style="margin-bottom:14px;">
      <div class="card">
        <h3>${escapeText(tour.name)} <span class="badge">${escapeText(tour.status)}</span></h3>
        <div class="controls edit-only" style="margin-bottom:10px;">
          <button type="button" class="btn" id="btnGenGroups">${escapeText(t(state.lang, "generateGroups"))}</button>
          <button type="button" class="btn" id="btnGenBracket">${escapeText(t(state.lang, "generateBracket"))}</button>
          <label style="flex-direction:row;align-items:center;gap:6px;">
            <input type="checkbox" class="check" id="chkOdds" ${settings.oddsEnabled !== false ? "checked" : ""} />
            ${escapeText(t(state.lang, "oddsEnabled"))}
          </label>
          <label style="flex-direction:row;align-items:center;gap:6px;">
            <input type="checkbox" class="check" id="chkSyncH2H" ${settings.syncStatsToGlobal !== false ? "checked" : ""} />
            ${escapeText(t(state.lang, "syncGlobal"))}
          </label>
        </div>
        <div class="grid-2">${groupCards}</div>
      </div>

      <div class="card">
        <h3>${escapeText(t(state.lang, "oddsTitle"))}</h3>
        ${oddsBoard.length ? `
          <div class="table-wrap">
            <table>
              <thead><tr><th>${escapeText(t(state.lang, "name"))}</th><th>%</th><th>Odds</th></tr></thead>
              <tbody>
                ${oddsBoard.map(x => `
                  <tr>
                    <td>${formatPlayerStacked(x.player, "?")}</td>
                    <td>${fmtPct(x.prob)}</td>
                    <td><strong>${fmtOdds(x.decimalOdds)}</strong></td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>
        ` : `<p class="hint">${escapeText(t(state.lang, "noData"))}</p>`}
      </div>
    </div>

    <div class="card">
      <h3>${escapeText(t(state.lang, "matchOdds"))} &amp; Scores</h3>
      ${matchRows || `<p class="hint">${escapeText(t(state.lang, "noData"))}</p>`}
    </div>
  `;

  bindTournamentActions(tour);
}

function renderPlayersView() {
  const host = document.getElementById("view-players");
  const tour = currentTour();
  const enrolledSet = new Set(state.enrolled.map(e => e.player_id));
  const showTourCols = Boolean(state.isAdmin && tour);
  const totalCols = showTourCols ? 8 : 6;
  const noDataLabel = t(state.lang, "noData");

  host.innerHTML = `
    <div id="playersCard" class="card players-card ${state.showAllPlayerCols ? "show-all-cols" : ""}">
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
        <h3 style="margin:0;">${escapeText(t(state.lang, "tabPlayers"))}</h3>
        <div class="controls">
          <button type="button" class="btn ghost" id="btnToggleAllCols" aria-pressed="${state.showAllPlayerCols}">
            ${state.showAllPlayerCols ? "Kompakt mobilvy" : "Visa alla kolumner"}
          </button>
          ${state.isAdmin ? `<button type="button" class="btn accent" id="btnNewPlayer">+ ${escapeText(t(state.lang, "newPlayer"))}</button>` : ""}
        </div>
      </div>

      <div id="playersTableWrap" class="table-wrap">
        <table class="players-table">
          <thead>
            <tr>
              <th>${escapeText(t(state.lang, "name"))}</th>
              <th class="col-secondary">${escapeText(t(state.lang, "avg3"))}</th>
              <th class="col-secondary">${escapeText(t(state.lang, "highCo"))}</th>
              <th class="col-secondary">${escapeText(t(state.lang, "doubles"))}</th>
              <th class="col-secondary">${escapeText(t(state.lang, "max180"))}</th>
              <th class="col-secondary">${escapeText(t(state.lang, "form"))}</th>
              ${showTourCols ? `<th>In Tour</th><th>Åtgärd</th>` : ""}
            </tr>
          </thead>
          <tbody id="playersBody">
            ${state.players.map(p => {
              const avg = p.avg_3dart ?? noDataLabel;
              const co = p.highest_checkout ?? noDataLabel;
              const dbl = p.doubles_pct ?? noDataLabel;
              const s180 = p.max_180s ?? noDataLabel;
              const form = p.form_rating ?? noDataLabel;
              const isOpen = state.openPlayerStatsIds.has(p.id);
              const isEnrolled = enrolledSet.has(p.id);

              return `
                <tr data-player-id="${escapeText(p.id)}">
                  <td>
                    <button type="button" class="player-btn" data-open-player="${escapeText(p.id)}" style="background:none;border:0;padding:0;color:inherit;text-align:left;cursor:${state.isAdmin ? "pointer" : "default"};">
                      ${formatPlayerStacked(p)}
                    </button>
                  </td>
                  <td class="col-secondary">${escapeText(avg)}</td>
                  <td class="col-secondary">${escapeText(co)}</td>
                  <td class="col-secondary">${escapeText(dbl)}</td>
                  <td class="col-secondary">${escapeText(s180)}</td>
                  <td class="col-secondary">${escapeText(form)}</td>
                  ${showTourCols ? `
                    <td>
                      <input type="checkbox" class="check" data-enroll="${escapeText(p.id)}" ${isEnrolled ? "checked" : ""} aria-label="In Tour ${escapeText(p.name)}" />
                    </td>
                    <td>
                      <div class="row-actions">
                        <button type="button" class="btn ghost btn-stats-toggle" data-stats-id="${escapeText(p.id)}">${isOpen ? "Dölj" : "Stats"}</button>
                        <button type="button" class="btn ghost" data-edit-player="${escapeText(p.id)}">Edit</button>
                        <button type="button" class="btn danger" data-del-player="${escapeText(p.id)}">×</button>
                      </div>
                    </td>
                  ` : ""}
                </tr>
                <tr class="stats-detail-row ${isOpen ? "open" : ""}" data-stats-row="${escapeText(p.id)}">
                  <td colspan="${totalCols}">
                    <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px 14px;font-size:0.84rem;color:var(--muted);">
                      <div>${escapeText(t(state.lang, "avg3"))}: <strong style="color:var(--text);">${escapeText(avg)}</strong></div>
                      <div>${escapeText(t(state.lang, "highCo"))}: <strong style="color:var(--text);">${escapeText(co)}</strong></div>
                      <div>${escapeText(t(state.lang, "doubles"))}: <strong style="color:var(--text);">${escapeText(dbl)}</strong></div>
                      <div>${escapeText(t(state.lang, "max180"))}: <strong style="color:var(--text);">${escapeText(s180)}</strong></div>
                      <div>${escapeText(t(state.lang, "form"))}: <strong style="color:var(--text);">${escapeText(form)}</strong></div>
                    </div>
                  </td>
                </tr>
              `;
            }).join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById("btnToggleAllCols")?.addEventListener("click", () => {
    captureScroll("#playersTableWrap");
    state.showAllPlayerCols = !state.showAllPlayerCols;
    renderPlayersView();
    restoreScroll("#playersTableWrap");
  });

  document.getElementById("btnNewPlayer")?.addEventListener("click", () => openPlayerDialog(null));

  const tbody = document.getElementById("playersBody");
  tbody?.addEventListener("click", async (e) => {
    const statsBtn = e.target.closest("[data-stats-id]");
    if (statsBtn) {
      const id = statsBtn.dataset.statsId;
      const detailRow = tbody.querySelector(`tr[data-stats-row="${id}"]`);
      if (state.openPlayerStatsIds.has(id)) {
        state.openPlayerStatsIds.delete(id);
        detailRow?.classList.remove("open");
        statsBtn.textContent = "Stats";
      } else {
        state.openPlayerStatsIds.add(id);
        detailRow?.classList.add("open");
        statsBtn.textContent = "Dölj";
      }
      return;
    }

    const editBtn = e.target.closest("[data-edit-player]");
    if (editBtn && state.isAdmin) {
      const player = state.players.find(p => p.id === editBtn.dataset.editPlayer);
      if (player) openPlayerDialog(player);
      return;
    }

    const openBtn = e.target.closest("[data-open-player]");
    if (openBtn && state.isAdmin) {
      const player = state.players.find(p => p.id === openBtn.dataset.openPlayer);
      if (player) openPlayerDialog(player);
      return;
    }

    const delBtn = e.target.closest("[data-del-player]");
    if (delBtn && state.isAdmin) {
      const id = delBtn.dataset.delPlayer;
      state.openPlayerStatsIds.delete(id);
      const res = await api.deletePlayer(state.pin, id);
      if (res?.error) { notifyError(res.error); return; }
      await loadAll({ preserveScroll: true });
    }
  });

  tbody?.addEventListener("change", async (e) => {
    const chk = e.target.closest("[data-enroll]");
    if (!chk || !tour || !state.isAdmin) return;

    const playerId = chk.dataset.enroll;
    const nextIds = new Set(state.enrolled.map(x => x.player_id));
    if (chk.checked) nextIds.add(playerId);
    else nextIds.delete(playerId);

    const entries = [...nextIds].map((player_id, i) => ({
      player_id,
      seed_group: String.fromCharCode(65 + (i % 2))
    }));

    state.enrolled = entries.map(x => ({ tournament_id: tour.id, ...x }));
    const res = await api.setTournamentPlayers(state.pin, tour.id, entries);
    if (res?.error) { notifyError(res.error); return; }
    await loadAll({ preserveScroll: true });
  });
}

function renderHubView() {
  const host = document.getElementById("view-hub");
  host.innerHTML = `
    <div class="grid-2">
      <div class="card">
        <h3>${escapeText(t(state.lang, "createTour"))}</h3>
        <form id="createTourForm" class="grid-2">
          <label>${escapeText(t(state.lang, "tourName"))}<input name="name" required /></label>
          <label>${escapeText(t(state.lang, "tourSlug"))}<input name="slug" required placeholder="winter-open" /></label>
          <label>${escapeText(t(state.lang, "oddGroupRule"))}
            <select name="oddGroupRule">
              <option value="balanced">${escapeText(t(state.lang, "oddBalanced"))}</option>
              <option value="wildcard">${escapeText(t(state.lang, "oddWildcard"))}</option>
            </select>
          </label>
          <label style="flex-direction:row;align-items:center;gap:6px;margin-top:18px;">
            <input type="checkbox" class="check" name="thirdPlaceMatch" checked />
            ${escapeText(t(state.lang, "thirdPlace"))}
          </label>
          <button type="submit" class="btn accent">${escapeText(t(state.lang, "createTour"))}</button>
        </form>
      </div>

      <div class="card">
        <h3>Tournaments</h3>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Name</th><th>Status</th><th>Link</th><th></th></tr></thead>
            <tbody>
              ${state.tournaments.map(tr => `
                <tr>
                  <td>${escapeText(tr.name)}</td>
                  <td><span class="badge">${escapeText(tr.status)}</span></td>
                  <td><code>?t=${escapeText(tr.slug)}</code></td>
                  <td>
                    <button type="button" class="btn danger" data-del-tour="${escapeText(tr.id)}">${escapeText(t(state.lang, "deleteTour"))}</button>
                  </td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  document.getElementById("createTourForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const { data, error } = await api.upsertTournament(state.pin, {
      name: fd.get("name"),
      slug: fd.get("slug"),
      status: "draft",
      settings: {
        thirdPlaceMatch: fd.get("thirdPlaceMatch") === "on",
        oddGroupRule: fd.get("oddGroupRule"),
        oddsEnabled: true,
        syncStatsToGlobal: true,
        oddsWeights: { avg3: 1, h2h: 1, checkout: 0.6, doubles: 0.7, max180: 0.4, form: 0.6, liveTour: 0.8 }
      }
    });
    if (error) { notifyError(error); return; }
    if (data?.id) state.activeTourId = data.id;
    await loadAll({ preserveScroll: false });
  });

  host.querySelectorAll("[data-del-tour]").forEach(btn =>
    btn.addEventListener("click", async () => {
      if (!confirm(t(state.lang, "deleteConfirm"))) return;
      const res = await api.deleteTournament(state.pin, btn.dataset.delTour);
      if (res?.error) { notifyError(res.error); return; }
      if (state.activeTourId === btn.dataset.delTour) state.activeTourId = null;
      await loadAll({ preserveScroll: false });
    })
  );
}

function bindTournamentActions(tour) {
  document.getElementById("btnGenGroups")?.addEventListener("click", async () => {
    const ids = state.enrolled.map(e => e.player_id);
    if (ids.length <= 4) return;
    const groupCount = Math.max(2, Math.round(ids.length / 4));
    const groups = buildRandomGroups(ids, groupCount);
    const groupMatches = buildGroupMatches(groups);
    const r1 = await api.upsertTournament(state.pin, { ...tour, status: "groups", groups });
    if (r1?.error) { notifyError(r1.error); return; }
    const r2 = await api.replaceMatches(state.pin, tour.id, groupMatches);
    if (r2?.error) { notifyError(r2.error); return; }
    await loadAll({ preserveScroll: true });
  });

  document.getElementById("btnGenBracket")?.addEventListener("click", async () => {
    const ko = buildKnockoutMatches(tour.groups || [], state.matches, tour.settings || {});
    const groupOnly = state.matches.filter(m => m.stage === "group");
    const r1 = await api.upsertTournament(state.pin, { ...tour, status: "knockout" });
    if (r1?.error) { notifyError(r1.error); return; }
    const r2 = await api.replaceMatches(state.pin, tour.id, [...groupOnly, ...ko]);
    if (r2?.error) { notifyError(r2.error); return; }
    await loadAll({ preserveScroll: true });
  });

  document.getElementById("chkOdds")?.addEventListener("change", async (e) => {
    const res = await api.upsertTournament(state.pin, {
      ...tour,
      settings: { ...(tour.settings || {}), oddsEnabled: e.target.checked }
    });
    if (res?.error) { notifyError(res.error); return; }
    await loadAll({ preserveScroll: true });
  });

  document.getElementById("chkSyncH2H")?.addEventListener("change", async (e) => {
    const res = await api.upsertTournament(state.pin, {
      ...tour,
      settings: { ...(tour.settings || {}), syncStatsToGlobal: e.target.checked }
    });
    if (res?.error) { notifyError(res.error); return; }
    await loadAll({ preserveScroll: true });
  });

  document.querySelectorAll("[data-save-match]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.saveMatch;
      const legsA = Number(document.querySelector(`[data-match-a="${id}"]`).value || 0);
      const legsB = Number(document.querySelector(`[data-match-b="${id}"]`).value || 0);
      const updated = state.matches.map(m => m.id === id ? { ...m, legs_a: legsA, legs_b: legsB, completed: true } : m);
      const r1 = await api.replaceMatches(state.pin, tour.id, updated);
      if (r1?.error) { notifyError(r1.error); return; }

      const match = updated.find(m => m.id === id);
      if (tour.settings?.syncStatsToGlobal !== false && match?.player_a_id && match?.player_b_id && legsA !== legsB) {
        const winnerId = legsA > legsB ? match.player_a_id : match.player_b_id;
        const loserId = legsA > legsB ? match.player_b_id : match.player_a_id;
        const winner = playerMap().get(winnerId);
        if (winner) {
          const h2h = { ...(winner.h2h || {}) };
          const prev = h2h[loserId] || { w: 0, l: 0 };
          h2h[loserId] = { w: (prev.w || 0) + 1, l: prev.l || 0 };
          const r2 = await api.upsertPlayer(state.pin, { ...winner, h2h });
          if (r2?.error) notifyError(r2.error);
        }
      }
      await loadAll({ preserveScroll: true });
    });
  });
}

function openPlayerDialog(player) {
  const dlg = document.getElementById("playerDialog");
  document.getElementById("pId").value = player?.id || "";
  document.getElementById("pName").value = player?.name || "";
  document.getElementById("pNick").value = player?.nickname || "";
  document.getElementById("pAvg").value = player?.avg_3dart ?? "";
  document.getElementById("pCo").value = player?.highest_checkout ?? "";
  document.getElementById("pDbl").value = player?.doubles_pct ?? "";
  document.getElementById("p180").value = player?.max_180s ?? "";
  document.getElementById("pForm").value = player?.form_rating ?? "";
  dlg.showModal();
}

// Global UI bindings
document.getElementById("btnLang").addEventListener("click", () => {
  state.lang = state.lang === "sv" ? "en" : "sv";
  localStorage.setItem("oche_lang", state.lang);
  render();
});

document.getElementById("btnAudience").addEventListener("click", () => {
  state.audienceMode = !state.audienceMode;
  document.body.classList.toggle("audience-mode", state.audienceMode);
});

document.getElementById("tourSelect").addEventListener("change", async (e) => {
  state.activeTourId = e.target.value;
  await loadAll({ preserveScroll: false });
});

document.querySelectorAll(".tab").forEach(tab => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach(x => x.classList.remove("active"));
    document.querySelectorAll(".view").forEach(x => x.classList.remove("active"));
    tab.classList.add("active");
    document.getElementById(`view-${tab.dataset.tab}`)?.classList.add("active");
  });
});

document.getElementById("btnAdmin").addEventListener("click", () => {
  document.getElementById("pinError").textContent = "";
  document.getElementById("pinDialog").showModal();
});

document.getElementById("pinForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const pin = document.getElementById("pinInput").value.trim();
  const { data, error } = await api.verifyPin(pin);
  if (error || !data) {
    document.getElementById("pinError").textContent = t(state.lang, "pinInvalid");
    return;
  }
  state.pin = pin;
  state.isAdmin = true;
  sessionStorage.setItem("oche_admin_pin", pin);
  document.getElementById("pinDialog").close();
  render();
});

document.getElementById("playerForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const existing = playerMap().get(document.getElementById("pId").value);
  const res = await api.upsertPlayer(state.pin, {
    id: existing?.id || null,
    name: document.getElementById("pName").value.trim(),
    nickname: document.getElementById("pNick").value.trim(),
    avg_3dart: document.getElementById("pAvg").value,
    highest_checkout: document.getElementById("pCo").value,
    doubles_pct: document.getElementById("pDbl").value,
    max_180s: document.getElementById("p180").value,
    form_rating: document.getElementById("pForm").value,
    h2h: existing?.h2h || {}
  });
  if (res?.error) { notifyError(res.error); return; }
  document.getElementById("playerDialog").close();
  await loadAll({ preserveScroll: true });
});

// Boot
(async () => {
  try {
    if (state.pin) {
      const { data } = await api.verifyPin(state.pin);
      state.isAdmin = Boolean(data);
    }
    await loadAll({ preserveScroll: false });
    subscribeRealtime(() => scheduleRealtimeReload());
  } catch (err) {
    render();
    const host = document.getElementById("view-tournament");
    if (host) host.innerHTML = `<div class="card"><p class="error">${escapeText(err.message || err)}</p></div>`;
  }
})();
