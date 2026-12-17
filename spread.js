import { randomInt } from 'node:crypto';
import { bridgeEdges } from './bridges.js';
import { graphData } from './network.js';

export const spreadDurationMs = 6 * 60 * 1000;
export const spreadCodeCount = 100;
const cooldownMs = 7_000;
const blue = 'blue';
const red = 'red';
const neutral = 'neutral';

function chooseSeeds(components, adjacent, roster, online, blueSeed, redSeed, preferredId) {
  const candidates = [];
  for (const component of components) {
    const available = component.filter((node) => online.has(roster[node]));
    for (const a of available) {
      if (blueSeed !== undefined && a !== blueSeed) continue;
      for (const b of available) {
        if (a !== b && (redSeed === undefined || b === redSeed)) candidates.push([a, b]);
      }
    }
  }
  if (!candidates.length) return null;
  const preferredIndex = roster.indexOf(preferredId);
  const preferred = blueSeed === undefined && redSeed === undefined
    ? candidates.filter((pair) => pair.includes(preferredIndex)) : [];
  // Give the person rehearsing a neutral neighbour to meet when the demo graph allows it.
  const withNeutralNeighbour = preferred.filter(([a, b]) =>
    adjacent[preferredIndex].size > 1 || !adjacent[a].has(b));
  const pool = withNeutralNeighbour.length ? withNeutralNeighbour : preferred.length ? preferred : candidates;
  return pool[randomInt(pool.length)];
}

export function startSpread(bridges, online, now, { preferredId, blueSeed, redSeed, duration = spreadDurationMs } = {}) {
  const { roster, baseEdges } = bridges;
  const newEdges = bridgeEdges(bridges);
  const { adjacent, components } = graphData({ nodeCount: roster.length, edges: [...baseEdges, ...newEdges] });
  const seeds = chooseSeeds(components, adjacent, roster, online, blueSeed, redSeed, preferredId);
  if (!seeds) return null;
  const colors = roster.map(() => neutral);
  const [first, second] = seeds;
  colors[first] = blue;
  colors[second] = red;

  const pool = Array.from({ length: spreadCodeCount }, (_, index) => String(index).padStart(2, '0'));
  const codes = roster.map(() => {
    const index = randomInt(pool.length);
    const code = pool[index];
    pool[index] = pool.at(-1);
    pool.pop();
    return code;
  });

  return {
    roster, baseEdges, newEdges, adjacent: adjacent.map((neighbors) => [...neighbors]), colors, codes,
    deadline: now + duration,
    cooldowns: roster.map(() => 0),
    encounters: [],
    ended: null,
  };
}

export function encounterProblem(game, a, b, now) {
  if (!game.adjacent[a].includes(b)) return 'Enter the code of one of your neighbours.';
  if (game.colors[a] === neutral) return 'You can start encounters once you have a colour.';
  if (game.colors[a] === game.colors[b]) return 'You already share the same idea.';
  if (game.cooldowns[a] > now || game.cooldowns[b] > now) return 'One of you is still on cooldown. Wait a few seconds.';
  return null;
}

function tally(colors) {
  const counts = { blue: 0, red: 0, neutral: 0 };
  for (const color of colors) counts[color]++;
  return counts;
}

export function spreadEncounter(game, a, b, now, draw = randomInt) {
  const neighbourhood = new Set([a, b, ...game.adjacent[a], ...game.adjacent[b]]);
  const support = tally([...neighbourhood].map((node) => game.colors[node]));
  const winner = draw(support.blue + support.red) < support.blue ? blue : red;
  const event = { a, b, support, winner, at: now, before: [game.colors[a], game.colors[b]] };
  const colors = [...game.colors];
  colors[a] = colors[b] = winner;
  const cooldowns = [...game.cooldowns];
  cooldowns[a] = cooldowns[b] = now + cooldownMs;
  const counts = tally(colors);
  return {
    ...game, colors, cooldowns, encounters: [...game.encounters, event],
    ended: counts.blue && counts.red ? null : 'extinction',
  };
}

export function spreadState(game, now) {
  const counts = tally(game.colors);
  return {
    graph: { nodeCount: game.roster.length, edges: game.baseEdges, bridges: game.newEdges, colors: game.colors },
    counts,
    seconds: game.ended ? 0 : Math.max(0, Math.ceil((game.deadline - now) / 1000)),
    eventCount: game.encounters.length,
    ended: game.ended,
    winner: game.ended ? (counts.blue === counts.red ? 'tie' : counts.blue > counts.red ? blue : red) : null,
  };
}

export function spreadPlayer(game, id, players, now, demo = false) {
  const index = game.roster.indexOf(id);
  if (index < 0) return null;

  const eventIndex = game.encounters.findLastIndex(({ a, b }) => a === index || b === index);
  const event = game.encounters[eventIndex];
  const last = event ? { event, eventIndex, other: event.a === index ? event.b : event.a } : null;
  const ownSide = last?.event.a === index ? 0 : 1;
  const before = last?.event.before[ownSide];
  return {
    color: game.colors[index],
    code: game.codes[index],
    cooldown: Math.max(0, Math.ceil((game.cooldowns[index] - now) / 1000)),
    neighbours: game.adjacent[index].map((node) => ({
      name: players[game.roster[node]].name, color: game.colors[node],
      ...(demo && players[game.roster[node]].simulated ? { code: game.codes[node] } : {}),
    })),
    last: last ? {
      number: last.eventIndex + 1,
      age: last.event.at === undefined ? null : Math.max(0, now - last.event.at),
      name: players[game.roster[last.other]].name,
      support: last.event.support,
      winner: last.event.winner,
      changed: before !== last.event.winner,
      blueBelow: before === blue || (before === neutral && last.event.before[1 - ownSide] === red),
    } : null,
  };
}
