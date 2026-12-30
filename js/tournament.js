function shuffleCopy(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function buildRandomGroups(playerIds, groupCount) {
  const count = Math.max(1, Number(groupCount) || 1);
  const shuffled = shuffleCopy(playerIds);
  const groups = Array.from({ length: count }, (_, i) => ({
    name: String.fromCharCode(65 + i),
    playerIds: []
  }));
  shuffled.forEach((id, idx) => groups[idx % count].playerIds.push(id));
  return groups;
}

export function buildGroupMatches(groups) {
  const list = [];
  for (const g of groups || []) {
    const ids = g.playerIds || [];
    let order = 1;
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        list.push({
          stage: "group",
          group_name: g.name,
          round_order: order++,
          player_a_id: ids[i],
          player_b_id: ids[j],
          legs_a: 0,
          legs_b: 0,
          completed: false,
          stats: {}
        });
      }
    }
  }
  return list;
}

export function computeStandings(groupPlayerIds, matches) {
  const table = new Map();
  for (const id of groupPlayerIds || []) {
    table.set(id, { playerId: id, pts: 0, legsFor: 0, legsAgainst: 0, diff: 0, wins: 0 });
  }

  for (const m of matches || []) {
    if (m.stage !== "group" || !m.completed) continue;
    const a = table.get(m.player_a_id);
    const b = table.get(m.player_b_id);
    if (!a || !b) continue;

    const legsA = Number(m.legs_a) || 0;
    const legsB = Number(m.legs_b) || 0;
    a.legsFor += legsA;
    a.legsAgainst += legsB;
    b.legsFor += legsB;
    b.legsAgainst += legsA;

    if (legsA > legsB) {
      a.pts += 2;
      a.wins += 1;
    } else if (legsB > legsA) {
      b.pts += 2;
      b.wins += 1;
    }
  }

  for (const r of table.values()) {
    r.diff = r.legsFor - r.legsAgainst;
  }

  const h2hWinner = (id1, id2) => {
    const m = (matches || []).find(x =>
      x.stage === "group" &&
      x.completed &&
      ((x.player_a_id === id1 && x.player_b_id === id2) || (x.player_a_id === id2 && x.player_b_id === id1))
    );
    if (!m) return 0;
    const legsA = Number(m.legs_a) || 0;
    const legsB = Number(m.legs_b) || 0;
    if (legsA === legsB) return 0;
    const winnerId = legsA > legsB ? m.player_a_id : m.player_b_id;
    return winnerId === id1 ? -1 : 1;
  };

  return [...table.values()].sort((x, y) =>
    y.pts - x.pts ||
    y.diff - x.diff ||
    h2hWinner(x.playerId, y.playerId) ||
    y.legsFor - x.legsFor
  );
}

function getMatchWinnerAndLoser(match) {
  if (!match?.completed) return { winnerId: null, loserId: null };
  const legsA = Number(match.legs_a) || 0;
  const legsB = Number(match.legs_b) || 0;
  if (legsA === legsB || !match.player_a_id || !match.player_b_id) {
    return { winnerId: null, loserId: null };
  }
  return legsA > legsB
    ? { winnerId: match.player_a_id, loserId: match.player_b_id }
    : { winnerId: match.player_b_id, loserId: match.player_a_id };
}

export function buildKnockoutMatches(groups, matches, settings) {
  const safeGroups = groups || [];
  const safeMatches = matches || [];
  const standingsByGroup = safeGroups.map(g => ({
    name: g.name,
    rows: computeStandings(g.playerIds || [], safeMatches)
  }));

  const qualifiers = [];
  for (const g of standingsByGroup) {
    if (g.rows[0]) qualifiers.push({ id: g.rows[0].playerId, seed: `${g.name}1` });
    if (g.rows[1]) qualifiers.push({ id: g.rows[1].playerId, seed: `${g.name}2` });
  }

  if (settings?.oddGroupRule === "wildcard" && standingsByGroup.length >= 3) {
    const thirds = standingsByGroup
      .map(g => g.rows[2])
      .filter(Boolean)
      .sort((a, b) => b.pts - a.pts || b.diff - a.diff || b.legsFor - a.legsFor);
    if (thirds[0] && !qualifiers.some(q => q.id === thirds[0].playerId)) {
      qualifiers.push({ id: thirds[0].playerId, seed: "WC" });
    }
  }

  const ko = [];
  const existingKo = safeMatches.filter(m => m.stage !== "group");
  const existingSf = existingKo.filter(m => m.stage === "sf").sort((a, b) => (a.round_order || 0) - (b.round_order || 0));

  if (qualifiers.length >= 4) {
    const pairs = qualifiers.length >= 8
      ? [[0, 7], [3, 4], [2, 5], [1, 6]]
      : [[0, 3], [1, 2]];
    const stage = pairs.length === 4 ? "qf" : "sf";

    pairs.forEach(([i, j], idx) => {
      if (qualifiers[i] && qualifiers[j]) {
        ko.push({
          stage,
          group_name: null,
          round_order: idx + 1,
          player_a_id: qualifiers[i].id,
          player_b_id: qualifiers[j].id,
          legs_a: 0,
          legs_b: 0,
          completed: false,
          stats: {}
        });
      }
    });
  }

  const sfWinners = [];
  const sfLosers = [];
  for (const m of existingSf) {
    const { winnerId, loserId } = getMatchWinnerAndLoser(m);
    if (winnerId) sfWinners.push(winnerId);
    if (loserId) sfLosers.push(loserId);
  }

  if (settings?.thirdPlaceMatch) {
    ko.push({
      stage: "third",
      group_name: null,
      round_order: 98,
      player_a_id: sfLosers[0] || null,
      player_b_id: sfLosers[1] || null,
      legs_a: 0,
      legs_b: 0,
      completed: false,
      stats: {}
    });
  }

  ko.push({
    stage: "final",
    group_name: null,
    round_order: 99,
    player_a_id: sfWinners[0] || null,
    player_b_id: sfWinners[1] || null,
    legs_a: 0,
    legs_b: 0,
    completed: false,
    stats: {}
  });

  return ko;
}
