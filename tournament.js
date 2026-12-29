export function buildRandomGroups(playerIds, groupCount) {
  const shuffled = [...playerIds].sort(() => Math.random() - 0.5);
  const groups = Array.from({ length: groupCount }, (_, i) => ({
    name: String.fromCharCode(65 + i),
    playerIds: []
  }));
  shuffled.forEach((id, idx) => groups[idx % groupCount].playerIds.push(id));
  return groups;
}

export function buildGroupMatches(groups) {
  const list = [];
  for (const g of groups) {
    const ids = g.playerIds;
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
  for (const id of groupPlayerIds) {
    table.set(id, { playerId: id, pts: 0, legsFor: 0, legsAgainst: 0, diff: 0, wins: 0 });
  }
  for (const m of matches) {
    if (m.stage !== "group" || !m.completed) continue;
    const a = table.get(m.player_a_id);
    const b = table.get(m.player_b_id);
    if (!a || !b) continue;
    a.legsFor += m.legs_a; a.legsAgainst += m.legs_b;
    b.legsFor += m.legs_b; b.legsAgainst += m.legs_a;
    if (m.legs_a > m.legs_b) { a.pts += 2; a.wins += 1; }
    else if (m.legs_b > m.legs_a) { b.pts += 2; b.wins += 1; }
  }
  for (const r of table.values()) r.diff = r.legsFor - r.legsAgainst;

  const h2hWinner = (id1, id2) => {
    const m = matches.find(x =>
      x.stage === "group" && x.completed &&
      ((x.player_a_id === id1 && x.player_b_id === id2) || (x.player_a_id === id2 && x.player_b_id === id1))
    );
    if (!m || m.legs_a === m.legs_b) return 0;
    const w = m.legs_a > m.legs_b ? m.player_a_id : m.player_b_id;
    return w === id1 ? -1 : 1;
  };

  return [...table.values()].sort((x, y) =>
    y.pts - x.pts ||
    y.diff - x.diff ||
    h2hWinner(x.playerId, y.playerId) ||
    y.legsFor - x.legsFor
  );
}

export function buildKnockoutMatches(groups, matches, settings) {
  const standingsByGroup = groups.map(g => ({
    name: g.name,
    rows: computeStandings(g.playerIds, matches)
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
    if (thirds[0]) qualifiers.push({ id: thirds[0].playerId, seed: "WC" });
  }

  // Classic cross-seeding for 4 or 8 qualifiers
  const ko = [];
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
  if (settings?.thirdPlaceMatch) {
    ko.push({ stage: "third", group_name: null, round_order: 98, player_a_id: null, player_b_id: null, legs_a: 0, legs_b: 0, completed: false, stats: {} });
  }
  ko.push({ stage: "final", group_name: null, round_order: 99, player_a_id: null, player_b_id: null, legs_a: 0, legs_b: 0, completed: false, stats: {} });
  return ko;
}