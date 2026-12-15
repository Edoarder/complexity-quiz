import { randomBytes } from 'node:crypto';
import { bridgeEligibility } from './bridges.js';
import { encounterProblem, spreadEncounter } from './spread.js';

const groups = [
  [['Ari', 'Sam'], { topic: 'networks', method: 'graph', material: 'interaction' }],
  [['Mina', 'Luca'], { topic: 'cities', method: 'simulation', material: 'mobility' }],
  [['Nora', 'Kai'], { topic: 'life', method: 'experiment', material: 'biological' }],
  [['Iris', 'Teo'], { topic: 'society', method: 'inference', material: 'online' }],
];

const ideas = [
  'Compare how information spreads through contact and mobility networks.',
  'Study how online discussion changes when people meet in person.',
  'Test whether the same network measures describe social and biological groups.',
  'Compare how local interactions shape collective behaviour in different datasets.',
];

export function demoPlayers() {
  return Object.fromEntries(groups.flatMap(([names, profile]) => names.map((name) => {
    const id = randomBytes(20).toString('hex');
    return [id, { id, name, profile, simulated: true }];
  })));
}

export function demoProfiles(players) {
  return Object.fromEntries(Object.values(players)
    .filter(({ simulated }) => simulated)
    .map(({ id, profile }) => [id, profile]));
}

export function demoVotes(players, fields, exact) {
  const offsets = [-0.4, -0.25, -0.1, 0, 0.1, 0.2, 0.4, 0.6];
  return Object.fromEntries(Object.values(players).filter(({ simulated }) => simulated)
    .map(({ id }, index) => [id, Object.fromEntries(fields.map(({ id: field, decimal }) => {
      const estimate = Math.max(0, exact[field] + Math.max(2, exact[field]) * offsets[index]);
      return [field, decimal ? Math.round(estimate * 10) / 10 : Math.round(estimate)];
    }))]));
}

export function demoBridgeTargets(game, players, index) {
  return game.roster.flatMap((id, target) =>
    players[id].simulated && !bridgeEligibility(game, index, target) ? [target] : []);
}

export function seedDemoBridges(game, players) {
  const human = game.roster.findIndex((id) => !players[id].simulated);
  // Keep the suggested partners free for the person playing the demo.
  const reserved = new Set(demoBridgeTargets(game, players, human).slice(0, 2));
  const bots = game.roster.flatMap((id, index) => players[id].simulated && !reserved.has(index) ? [index] : []);
  const links = [...game.links];
  const updated = { ...game, links };
  for (const a of bots) {
    const b = bots.find((candidate) => !bridgeEligibility(updated, a, candidate));
    if (b === undefined) continue;
    links.push({ id: randomBytes(10).toString('hex'), a, b, idea: ideas[links.length % ideas.length] });
    if (links.length - game.links.length === 2) break;
  }
  return updated;
}

export function demoReplyIdea(pair) {
  return ideas[(pair.a + pair.b) % ideas.length];
}

export function simulateEncounter(game, players, now) {
  const moves = game.roster.flatMap((id, a) => players[id].simulated
    ? game.adjacent[a].filter((b) => !encounterProblem(game, a, b, now)).map((b) => [a, b])
    : []);
  const next = moves.find(([, b]) => !players[game.roster[b]].simulated) ?? moves[0];
  return next ? spreadEncounter(game, ...next, now) : null;
}
