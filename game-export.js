import { bridgeSummary } from './bridges.js';
import { estimateQuestions } from './estimation.js';
import { networkQuestions } from './network.js';
import { readyCheck } from './rounds.js';
import { spreadState } from './spread.js';

export function exportGame(room, now) {
  const players = Object.values(room.players);
  const ids = new Map(players.map(({ id }, index) => [id, 'P' + (index + 1)]));
  const participant = (id) => ids.get(id);
  const responses = (values = {}) => Object.fromEntries(Object.entries(values)
    .map(([id, value]) => [participant(id), value]));
  const network = (graph) => graph ? { ...graph, nodePlayers: (graph.nodePlayers ?? []).map(participant) } : null;
  const bridgeGame = room.bridges;
  const game = room.spread;
  const initialColors = game?.colors.slice();
  for (const { a, b, before } of game?.encounters.slice().reverse() ?? []) {
    if (before) [initialColors[a], initialColors[b]] = before;
  }
  return {
    schemaVersion: 1,
    room: room.code,
    demo: Boolean(room.demo),
    exportedAt: new Date(now).toISOString(),
    phase: room.phase,
    participants: players.map(({ id, name, simulated }) => ({ id: participant(id), name, simulated: Boolean(simulated) })),
    readyCheck: { ...readyCheck, latestAnswers: responses(room.answers) },
    research: { questions: networkQuestions, latestProfiles: responses(room.networkProfiles), network: network(room.network) },
    estimation: room.estimation ? {
      questions: estimateQuestions,
      questionNumber: room.estimation.index + 1,
      latestVotes: responses(room.estimation.votes),
      exact: room.estimation.exact,
      results: room.estimation.results,
    } : null,
    bridges: bridgeGame ? {
      roster: bridgeGame.roster.map(participant),
      source: bridgeGame.source,
      round: bridgeGame.number ?? 1,
      roundStart: bridgeGame.roundStart ?? 0,
      ...bridgeSummary(bridgeGame),
      links: bridgeGame.links,
      hostLinks: bridgeGame.hostLinks ?? [],
    } : null,
    spread: game ? {
      roster: game.roster.map(participant),
      ...spreadState(game, now),
      deadline: new Date(game.deadline).toISOString(),
      initialColors,
      encounters: game.encounters.map(({ at, a, b, before, winner, support }) => ({
        at: at === undefined ? null : new Date(at).toISOString(),
        initiator: participant(game.roster[a]),
        target: participant(game.roster[b]),
        before, winner, support,
      })),
    } : null,
    events: (room.history ?? []).map(({ at, actor, target, votes, graph, ...event }) => ({
      ...event,
      at: new Date(at).toISOString(),
      ...(actor ? { actor: participant(actor) } : {}),
      ...(target ? { target: participant(target) } : {}),
      ...(votes ? { votes: responses(votes) } : {}),
      ...(graph ? { graph: network(graph) } : {}),
    })),
  };
}
