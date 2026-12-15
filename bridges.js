import { graphData, linkProfiles } from './network.js';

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
    number: 1,
    roundStart: 0,
    deadline: now + bridgeDurationMs,
    pending: [],
    links: [],
    showIdeas: false,
  };
}

export function startSecondBridgeRound(game, now) {
  return {
    ...game,
    number: 2,
    roundStart: game.links.length,
    deadline: now + bridgeDurationMs,
    pending: [],
    links: [...game.links],
    showIdeas: false,
  };
}

export function normalizeIdea(value) {
  if (typeof value !== 'string') return null;
  const idea = value.trim().replace(/\s+/gu, ' ');
  return idea.length && idea.length <= ideaLimit ? idea : null;
}

export function bridgeIdeas({ idea, replyIdea }) {
  return replyIdea && replyIdea.toLowerCase() !== idea.toLowerCase() ? [idea, replyIdea] : [idea];
}

function involves(pair, index) {
  return pair.a === index || pair.b === index;
}

function roundBridges(game) {
  return game.links.slice(game.roundStart ?? 0);
}

export function pendingBridge(game, index) {
  return game.pending.find((bridge) => involves(bridge, index));
}

export function confirmBridge(game, pair, replyIdea) {
  return {
    ...game,
    pending: game.pending.filter(({ id }) => id !== pair.id),
    links: [...game.links, { id: pair.id, a: pair.a, b: pair.b, idea: pair.idea, replyIdea }],
  };
}

export function bridgeEligibility(game, a, b) {
  if (a === b || a < 0 || b < 0 || b >= game.roster.length) {
    return 'Enter the name of another participant as they entered it when joining.';
  }
  if (roundBridges(game).some((bridge) => involves(bridge, a) || involves(bridge, b))) {
    return 'One of you has already built a bridge this round.';
  }
  if (pendingBridge(game, a) || pendingBridge(game, b)) return 'One of you already has a bridge waiting for confirmation.';
  if (game.crossTopics && game.topics[a] && game.topics[a] === game.topics[b]) {
    return 'Choose someone who picked a different research topic.';
  }
  if (game.baseEdges.some(([x, y]) => (x === a && y === b) || (x === b && y === a)) ||
      game.links.some((bridge) => involves(bridge, a) && involves(bridge, b))) {
    return 'You are already linked. Try meeting someone new.';
  }
  return null;
}

function reachability(game, bridges) {
  const { adjacent, components } = graphData({
    nodeCount: game.roster.length,
    edges: [...game.baseEdges, ...bridges],
  });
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
  return { eligible, reachable, components: components.length };
}

export function bridgeSummary(game) {
  const bridges = game.links.map(({ a, b }) => [a, b]);
  const roundStart = game.roundStart ?? 0;
  const roundCount = bridges.length - roundStart;
  const before = reachability(game, bridges.slice(0, roundStart));
  const after = roundCount ? reachability(game, bridges) : before;
  const first = roundCount > 1 ? reachability(game, bridges.slice(0, roundStart + 1)) : after;
  return {
    graph: {
      nodeCount: game.roster.length,
      edges: game.baseEdges,
      bridges,
    },
    roundCount,
    componentsBefore: before.components,
    componentsAfter: after.components,
    before: before.reachable,
    after: after.reachable,
    eligible: before.eligible,
    firstBridgeGain: first.reachable - before.reachable,
    spotlightIndex: roundCount ? roundStart : null,
  };
}

export function bridgePlayerState(game, id, players, active) {
  const index = game.roster.indexOf(id);
  if (index < 0) return null;
  const pending = active ? pendingBridge(game, index) : undefined;
  const accepted = roundBridges(game).find((bridge) => involves(bridge, index));
  const pair = accepted ?? pending;
  return {
    pair: pair ? {
      id: pair.id,
      ideas: bridgeIdeas(pair),
      partner: players[game.roster[pair.a === index ? pair.b : pair.a]].name,
      state: accepted ? 'accepted' : pair.a === index ? 'outgoing' : 'incoming',
    } : null,
  };
}
