import { linkProfiles } from './network.js';

export const bridgeDurationMs = 6 * 60 * 1000;
export const ideaLimit = 160;

export function startBridges(room, now) {
  const source = room.network.nodePlayers?.length ? 'quiz' : 'participants';
  const basePlayers = source === 'quiz' ? room.network.nodePlayers : Object.keys(room.players);
  const roster = [...new Set([...basePlayers, ...Object.keys(room.players)])];
  const profiles = roster.map((id) => room.networkProfiles?.[id] ?? {});
  const topics = profiles.map(({ topic }) => topic && topic !== 'other' ? topic : null);
  const baseEdges = source === 'quiz' ? room.network.edges : linkProfiles(profiles, 2).edges;
  return {
    roster, topics, source, baseEdges,
    crossTopics: new Set(topics.filter(Boolean)).size >= 2,
    deadline: now + bridgeDurationMs,
    pending: [],
    links: [],
    showIdeas: false,
  };
}

export function codeFor(index) {
  return String(index + 1).padStart(3, '0');
}

export function normalizeBridgeCode(value) {
  return typeof value === 'string' && /^\d{3}$/.test(value.trim()) ? Number(value.trim()) - 1 : -1;
}

export function normalizeIdea(value) {
  if (typeof value !== 'string') return null;
  const idea = value.trim().replace(/\s+/gu, ' ');
  return idea.length && idea.length <= ideaLimit ? idea : null;
}

function involves(pair, index) {
  return pair.a === index || pair.b === index;
}

export function hasBridge(game, index) {
  return game.links.some((bridge) => involves(bridge, index));
}

export function pendingBridge(game, index) {
  return game.pending.find((bridge) => involves(bridge, index));
}

export function bridgeEligibility(game, a, b) {
  if (a === b || a < 0 || b < 0 || b >= game.roster.length) {
    return 'Enter the code of another participant in this game.';
  }
  if (hasBridge(game, a) || hasBridge(game, b)) return 'One of you has already built a bridge.';
  if (pendingBridge(game, a) || pendingBridge(game, b)) return 'One of you already has a bridge waiting for confirmation.';
  if (game.crossTopics && game.topics[a] && game.topics[a] === game.topics[b]) {
    return 'Choose someone who picked a different research topic.';
  }
  if (game.baseEdges.some(([x, y]) => (x === a && y === b) || (x === b && y === a))) {
    return 'You are already linked. Try meeting someone new.';
  }
  return null;
}

function reachablePairs(game, links) {
  const adjacent = Array.from({ length: game.roster.length }, () => new Set());
  for (const [a, b] of [...game.baseEdges, ...links.map(({ a, b }) => [a, b])]) {
    adjacent[a].add(b);
    adjacent[b].add(a);
  }

  let eligible = 0;
  let reachable = 0;
  for (let a = 0; a < adjacent.length; a++) {
    const withinTwo = new Set(adjacent[a]);
    for (const neighbor of adjacent[a]) {
      for (const next of adjacent[neighbor]) withinTwo.add(next);
    }
    for (let b = a + 1; b < adjacent.length; b++) {
      if (game.crossTopics && (!game.topics[a] || !game.topics[b] || game.topics[a] === game.topics[b])) continue;
      eligible++;
      if (withinTwo.has(b)) reachable++;
    }
  }
  return { eligible, reachable };
}

export function bridgeSummary(game) {
  const before = reachablePairs(game, []);
  const after = reachablePairs(game, game.links);
  return {
    graph: {
      nodeCount: game.roster.length,
      edges: game.baseEdges,
      bridges: game.links.map(({ a, b }) => [a, b]),
    },
    before: before.reachable,
    after: after.reachable,
    eligible: before.eligible,
    firstBridgeGain: game.links.length ? reachablePairs(game, game.links.slice(0, 1)).reachable - before.reachable : 0,
  };
}

export function bridgePlayerState(game, id, players, active) {
  const index = game.roster.indexOf(id);
  if (index < 0) return null;
  const pending = active ? pendingBridge(game, index) : undefined;
  const accepted = game.links.find((bridge) => involves(bridge, index));
  const pair = accepted ?? pending;
  return {
    code: codeFor(index),
    pair: pair ? {
      id: pair.id,
      idea: pair.idea,
      partner: players[game.roster[pair.a === index ? pair.b : pair.a]].name,
      state: accepted ? 'accepted' : pair.a === index ? 'outgoing' : 'incoming',
    } : null,
  };
}
