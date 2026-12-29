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
  activeTab: "tournament"
};

const playerMap = () => new Map(state.players.map(p => [p.id, p]));
const currentTour = () => state.tournaments.find(x => x.id === state.activeTourId) || state.tournaments[0] || null;

function applyLang() {
  document.documentElement.lang = state.lang;
  document.getElementById("btnLang").textContent = state.lang === "sv" ? "EN" : "SV";
  document.querySelectorAll("[data-i18n]").forEach(el => {
    el.textContent = t(state.lang, el.dataset.i18n);
  });
}

async function loadAll() {
  const [{ data: players }, { data: tours }] = await Promise.all([
    supabase.from("players").select("*").order("name"),
    supabase.from("tournaments").select("*").order("created_at", { ascending: false })
  ]);
  state.players = players || [];
  state.tournaments = tours || [];

  const urlSlug = new URLSearchParams(location.search).get("t");
  const matched = urlSlug ? state.tournaments.find(x => x.slug === urlSlug) : null;
  if (!state.activeTourId || !state.tournaments.some(x => x.id === state.activeTourId)) {
    state.activeTourId = matched?.id || state.tournaments[0]?.id || null;
  }

  if (state.activeTourId) {
    const [{ data: enrolled }, { data: matches }] = await Promise.all([
      supabase.from("tournament_players").select("*").eq("tournament_id", state.activeTourId),
      supabase.from("matches").select("*").eq("tournament_id", state.activeTourId).order("round_order")
    ]);
    state.enrolled = enrolled || [];
    state.matches = matches || [];
  } else {
    state.enrolled = [];
    state.matches = [];
  }
  render();
}

function render() {
  applyLang();
  document.querySelectorAll(".admin-only").forEach(el => el.classList.toggle("hidden", !state.isAdmin));

  const sel = document.getElementById("tourSelect");
  sel.innerHTML = state.tournaments.map(tr =>
    `<option value="${tr.id}" ${tr.id === state.activeTourId ? "selected" : ""}>${tr.name}</option>`
  ).join("");

  renderTournamentView();
  renderPlayersView();
  if (state.isAdmin) renderHubView();
}

function renderTournamentView() {
  const host = document.getElementById("view-tournament");
  const tour = currentTour();
  if (!tour) {
    host.innerHTML = `<div class="card"><p>${t(state.lang, "hubSubtitle")}</p></div>`;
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
      <div class="card">
        <h4>${t(state.lang, "groupsTitle")} ${g.name}</h4>
        <table>
          <thead><tr><th>#</th><th>${t(state.lang, "name")}</th><th>Pts</th><th>+/-</th></tr></thead>
          <tbody>
            ${rows.map((r, i) => `
              <tr>
                <td>${i + 1}</td>
                <td>${pMap.get(r.playerId)?.name || "?"}</td>
                <td>${r.pts}</td>
                <td>${r.diff >= 0 ? `+${r.diff}` : r.diff}</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>`;
  }).join("");

  const matchRows = state.matches.map(m => {
    const a = pMap.get(m.player_a_id);
    const b = pMap.get(m.player_b_id);
    let oddsBadge = "";
    if (settings.oddsEnabled !== false && a && b) {
      const o = computeMatchDecimalOdds(a, b, enrolledPlayers, state.matches, settings);
      oddsBadge = `<span class="badge">${o.oddsA.toFixed(2)} / ${o.oddsB.toFixed(2)}</span>`;
    }
    return `
      <div class="match-row">
        <div>
          <span class="badge">${m.stage.toUpperCase()}${m.group_name ? ` ${m.group_name}` : ""}</span>
          <strong>${a?.name || "TBD"}</strong> vs <strong>${b?.name || "TBD"}</strong>
          ${oddsBadge}
        </div>
        <div class="score-inputs">
          <input type="number" min="0" data-match-a="${m.id}" value="${m.legs_a}" ${state.isAdmin ? "" : "disabled"} />
          <span>-</span>
          <input type="number" min="0" data-match-b="${m.id}" value="${m.legs_b}" ${state.isAdmin ? "" : "disabled"} />
          ${state.isAdmin ? `<button class="btn" data-save-match="${m.id}">${t(state.lang, "save")}</button>` : ""}
        </div>
      </div>`;
  }).join("");

  host.innerHTML = `
    <div class="grid-2" style="margin-bottom:14px;">
      <div class="card">
        <h3>${tour.name} <span class="badge">${tour.status}</span></h3>
        <div class="controls edit-only" style="margin-bottom:10px;">
          <button class="btn" id="btnGenGroups">${t(state.lang, "generateGroups")}</button>
          <button class="btn" id="btnGenBracket">${t(state.lang, "generateBracket")}</button>
          <label style="flex-direction:row;align-items:center;gap:6px;">
            <input type="checkbox" id="chkOdds" ${settings.oddsEnabled !== false ? "checked" : ""} />
            ${t(state.lang, "oddsEnabled")}
          </label>
          <label style="flex-direction:row;align-items:center;gap:6px;">
            <input type="checkbox" id="chkSyncH2H" ${settings.syncStatsToGlobal !== false ? "checked" : ""} />
            ${t(state.lang, "syncGlobal")}
          </label>
        </div>
        <div class="grid-2">${groupCards}</div>
      </div>

      <div class="card">
        <h3>${t(state.lang, "oddsTitle")}</h3>
        ${oddsBoard.length ? `
          <table>
            <thead><tr><th>${t(state.lang, "name")}</th><th>%</th><th>Odds</th></tr></thead>
            <tbody>
              ${oddsBoard.map(x => `
                <tr>
                  <td>${x.player.name}</td>
                  <td>${(x.prob * 100).toFixed(1)}%</td>
                  <td><strong>${x.decimalOdds.toFixed(2)}</strong></td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        ` : `<p class="hint">${t(state.lang, "noData")}</p>`}
      </div>
    </div>

    <div class="card">
      <h3>${t(state.lang, "matchOdds")} & Scores</h3>
      ${matchRows || `<p class="hint">${t(state.lang, "noData")}</p>`}
    </div>
  `;

  bindTournamentActions(tour);
}

function renderPlayersView() {
  const host = document.getElementById("view-players");
  const tour = currentTour();
  const enrolledSet = new Set(state.enrolled.map(e => e.player_id));

  host.innerHTML = `
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <h3>${t(state.lang, "tabPlayers")}</h3>
        ${state.isAdmin ? `<button class="btn accent" id="btnNewPlayer">+ ${t(state.lang, "newPlayer")}</button>` : ""}
      </div>
      <table>
        <thead>
          <tr>
            <th>${t(state.lang, "name")}</th>
            <th>${t(state.lang, "avg3")}</th>
            <th>${t(state.lang, "highCo")}</th>
            <th>${t(state.lang, "doubles")}</th>
            <th>${t(state.lang, "max180")}</th>
            <th>${t(state.lang, "form")}</th>
            ${state.isAdmin && tour ? `<th>In Tour</th><th></th>` : ""}
          </tr>
        </thead>
        <tbody>
          ${state.players.map(p => `
            <tr>
              <td><strong>${p.name}</strong> ${p.nickname ? `<small class="hint">"${p.nickname}"</small>` : ""}</td>
              <td>${p.avg_3dart ?? t(state.lang, "noData")}</td>
              <td>${p.highest_checkout ?? t(state.lang, "noData")}</td>
              <td>${p.doubles_pct ?? t(state.lang, "noData")}</td>
              <td>${p.max_180s ?? t(state.lang, "noData")}</td>
              <td>${p.form_rating ?? t(state.lang, "noData")}</td>
              ${state.isAdmin && tour ? `
                <td><input type="checkbox" data-enroll="${p.id}" ${enrolledSet.has(p.id) ? "checked" : ""} /></td>
                <td class="controls">
                  <button class="btn ghost" data-edit-player="${p.id}">Edit</button>
                  <button class="btn danger" data-del-player="${p.id}">×</button>
                </td>
              ` : ""}
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  `;

  document.getElementById("btnNewPlayer")?.addEventListener("click", () => openPlayerDialog(null));
  host.querySelectorAll("[data-edit-player]").forEach(btn =>
    btn.addEventListener("click", () => openPlayerDialog(state.players.find(p => p.id === btn.dataset.editPlayer)))
  );
  host.querySelectorAll("[data-del-player]").forEach(btn =>
    btn.addEventListener("click", async () => {
      await api.deletePlayer(state.pin, btn.dataset.delPlayer);
      await loadAll();
    })
  );
  host.querySelectorAll("[data-enroll]").forEach(chk =>
    chk.addEventListener("change", async () => {
      const next = new Set(enrolledSet);
      if (chk.checked) next.add(chk.dataset.enroll);
      else next.delete(chk.dataset.enroll);
      const entries = [...next].map((player_id, i) => ({
        player_id,
        seed_group: String.fromCharCode(65 + (i % 2))
      }));
      await api.setTournamentPlayers(state.pin, tour.id, entries);
      await loadAll();
    })
  );
}

function renderHubView() {
  const host = document.getElementById("view-hub");
  host.innerHTML = `
    <div class="grid-2">
      <div class="card">
        <h3>${t(state.lang, "createTour")}</h3>
        <form id="createTourForm" class="grid-2">
          <label>${t(state.lang, "tourName")}<input name="name" required /></label>
          <label>${t(state.lang, "tourSlug")}<input name="slug" required placeholder="winter-open" /></label>
          <label>${t(state.lang, "oddGroupRule")}
            <select name="oddGroupRule">
              <option value="balanced">${t(state.lang, "oddBalanced")}</option>
              <option value="wildcard">${t(state.lang, "oddWildcard")}</option>
            </select>
          </label>
          <label style="flex-direction:row;align-items:center;gap:6px;margin-top:18px;">
            <input type="checkbox" name="thirdPlaceMatch" checked />
            ${t(state.lang, "thirdPlace")}
          </label>
          <button type="submit" class="btn accent">${t(state.lang, "createTour")}</button>
        </form>
      </div>

      <div class="card">
        <h3>Tournaments</h3>
        <table>
          <thead><tr><th>Name</th><th>Status</th><th>Link</th><th></th></tr></thead>
          <tbody>
            ${state.tournaments.map(tr => `
              <tr>
                <td>${tr.name}</td>
                <td><span class="badge">${tr.status}</span></td>
                <td><code>?t=${tr.slug}</code></td>
                <td>
                  <button class="btn danger" data-del-tour="${tr.id}">${t(state.lang, "deleteTour")}</button>
                </td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById("createTourForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const { data } = await api.upsertTournament(state.pin, {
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
    if (data?.id) state.activeTourId = data.id;
    await loadAll();
  });

  host.querySelectorAll("[data-del-tour]").forEach(btn =>
    btn.addEventListener("click", async () => {
      if (!confirm(t(state.lang, "deleteConfirm"))) return;
      await api.deleteTournament(state.pin, btn.dataset.delTour);
      if (state.activeTourId === btn.dataset.delTour) state.activeTourId = null;
      await loadAll();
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
    await api.upsertTournament(state.pin, { ...tour, status: "groups", groups });
    await api.replaceMatches(state.pin, tour.id, groupMatches);
    await loadAll();
  });

  document.getElementById("btnGenBracket")?.addEventListener("click", async () => {
    const ko = buildKnockoutMatches(tour.groups || [], state.matches, tour.settings || {});
    const groupOnly = state.matches.filter(m => m.stage === "group");
    await api.upsertTournament(state.pin, { ...tour, status: "knockout" });
    await api.replaceMatches(state.pin, tour.id, [...groupOnly, ...ko]);
    await loadAll();
  });

  document.getElementById("chkOdds")?.addEventListener("change", async (e) => {
    await api.upsertTournament(state.pin, {
      ...tour,
      settings: { ...(tour.settings || {}), oddsEnabled: e.target.checked }
    });
    await loadAll();
  });

  document.getElementById("chkSyncH2H")?.addEventListener("change", async (e) => {
    await api.upsertTournament(state.pin, {
      ...tour,
      settings: { ...(tour.settings || {}), syncStatsToGlobal: e.target.checked }
    });
    await loadAll();
  });

  document.querySelectorAll("[data-save-match]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.saveMatch;
      const legsA = Number(document.querySelector(`[data-match-a="${id}"]`).value || 0);
      const legsB = Number(document.querySelector(`[data-match-b="${id}"]`).value || 0);
      const updated = state.matches.map(m => m.id === id ? { ...m, legs_a: legsA, legs_b: legsB, completed: true } : m);
      await api.replaceMatches(state.pin, tour.id, updated);

      const match = updated.find(m => m.id === id);
      if (tour.settings?.syncStatsToGlobal !== false && match?.player_a_id && match?.player_b_id && legsA !== legsB) {
        const winnerId = legsA > legsB ? match.player_a_id : match.player_b_id;
        const loserId = legsA > legsB ? match.player_b_id : match.player_a_id;
        const winner = playerMap().get(winnerId);
        if (winner) {
          const h2h = { ...(winner.h2h || {}) };
          const prev = h2h[loserId] || { w: 0, l: 0 };
          h2h[loserId] = { w: (prev.w || 0) + 1, l: prev.l || 0 };
          await api.upsertPlayer(state.pin, { ...winner, h2h });
        }
      }
      await loadAll();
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
  await loadAll();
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
  await api.upsertPlayer(state.pin, {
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
  document.getElementById("playerDialog").close();
  await loadAll();
});

// Boot
(async () => {
  try {
    if (state.pin) {
      const { data } = await api.verifyPin(state.pin);
      state.isAdmin = Boolean(data);
    }
    await loadAll();
    subscribeRealtime(() => loadAll());
  } catch (err) {
    render();
    const host = document.getElementById("view-tournament");
    if (host) host.innerHTML = `<div class="card"><p class="error">${err.message || err}</p></div>`;
  }
})();
