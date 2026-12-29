function numOrNull(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function ratioFromStats(players, matches, settings) {
  const weights = settings?.oddsWeights || {};
  const scores = new Map();
  for (const p of players) scores.set(p.id, { sum: 0, wSum: 0 });

  const addSignal = (playerId, normalized01, weight) => {
    const w = numOrNull(weight);
    if (!w || w <= 0 || normalized01 === null) return;
    const entry = scores.get(playerId);
    if (!entry) return;
    entry.sum += normalized01 * w;
    entry.wSum += w;
  };

  const normalizeMetric = (getter, minFloor, span) => {
    const vals = players.map(p => numOrNull(getter(p))).filter(v => v !== null);
    if (!vals.length) return new Map();
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const out = new Map();
    for (const p of players) {
      const v = numOrNull(getter(p));
      if (v === null) { out.set(p.id, null); continue; }
      out.set(p.id, max === min ? 0.5 : (v - min) / (max - min));
    }
    return out;
  };

  const avgMap = normalizeMetric(p => p.avg_3dart);
  const coMap  = normalizeMetric(p => p.highest_checkout);
  const dblMap = normalizeMetric(p => p.doubles_pct);
  const m180Map = normalizeMetric(p => p.max_180s);
  const formMap = normalizeMetric(p => p.form_rating);

  // Live tournament performance (only completed matches)
  const tourWins = new Map();
  const tourLegsDiff = new Map();
  for (const m of matches) {
    if (!m.completed) continue;
    const diff = m.legs_a - m.legs_b;
    tourLegsDiff.set(m.player_a_id, (tourLegsDiff.get(m.player_a_id) || 0) + diff);
    tourLegsDiff.set(m.player_b_id, (tourLegsDiff.get(m.player_b_id) || 0) - diff);
    if (m.legs_a > m.legs_b) tourWins.set(m.player_a_id, (tourWins.get(m.player_a_id) || 0) + 1);
    if (m.legs_b > m.legs_a) tourWins.set(m.player_b_id, (tourWins.get(m.player_b_id) || 0) + 1);
  }
  const liveMap = normalizeMetric(p => {
    const hasW = tourWins.has(p.id) || tourLegsDiff.has(p.id);
    if (!hasW) return null;
    return (tourWins.get(p.id) || 0) * 3 + (tourLegsDiff.get(p.id) || 0) * 0.25;
  });

  for (const p of players) {
    addSignal(p.id, avgMap.get(p.id), weights.avg3);
    addSignal(p.id, coMap.get(p.id), weights.checkout);
    addSignal(p.id, dblMap.get(p.id), weights.doubles);
    addSignal(p.id, m180Map.get(p.id), weights.max180);
    addSignal(p.id, formMap.get(p.id), weights.form);
    addSignal(p.id, liveMap.get(p.id), weights.liveTour);
  }

  // Strength rating (fallback 0.5 if a player has zero stats recorded)
  const ratings = new Map();
  for (const p of players) {
    const e = scores.get(p.id);
    ratings.set(p.id, e && e.wSum > 0 ? e.sum / e.wSum : 0.5);
  }
  return ratings;
}

export function computeMatchDecimalOdds(playerA, playerB, allPlayers, matches, settings) {
  const ratings = ratioFromStats(allPlayers, matches, settings);
  const rA = ratings.get(playerA.id) ?? 0.5;
  const rB = ratings.get(playerB.id) ?? 0.5;

  let logitDiff = (rA - rB) * 3.2;

  const h2hWeight = numOrNull(settings?.oddsWeights?.h2h) ?? 0;
  if (h2hWeight > 0) {
    const recA = playerA.h2h?.[playerB.id];
    const recB = playerB.h2h?.[playerA.id];
    const wA = (numOrNull(recA?.w) ?? 0) + (numOrNull(recB?.l) ?? 0);
    const wB = (numOrNull(recA?.l) ?? 0) + (numOrNull(recB?.w) ?? 0);
    const total = wA + wB;
    if (total > 0) {
      const h2hShare = (wA - wB) / total; // -1..+1 only when H2H exists
      logitDiff += h2hShare * 1.1 * h2hWeight;
    }
  }

  const pA = 1 / (1 + Math.exp(-logitDiff));
  const pB = 1 - pA;
  return {
    probA: pA,
    probB: pB,
    oddsA: Number((1 / Math.max(pA, 0.02)).toFixed(2)),
    oddsB: Number((1 / Math.max(pB, 0.02)).toFixed(2))
  };
}

export function computeTournamentWinnerOdds(players, matches, settings) {
  if (!players.length) return [];
  const ratings = ratioFromStats(players, matches, settings);
  const expWeights = players.map(p => Math.exp((ratings.get(p.id) ?? 0.5) * 3.6));
  const total = expWeights.reduce((a, b) => a + b, 0) || 1;

  return players
    .map((p, i) => {
      const prob = expWeights[i] / total;
      return {
        player: p,
        prob,
        decimalOdds: Number((1 / Math.max(prob, 0.02)).toFixed(2))
      };
    })
    .sort((a, b) => a.decimalOdds - b.decimalOdds);
}