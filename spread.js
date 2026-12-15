import { randomInt } from 'node:crypto';

export const spreadDurationMs = 6 * 60 * 1000;
export const spreadCodeCount = 100;
const cooldownMs = 12_000;
const blue = 'blue';
const red = 'red';
const neutral = 'neutral';

function distancesFrom(adjacent, start) {
  const distance = new Map([[start, 0]]);
  const queue = [start];
  for (const node of queue) {
    for (const neighbor of adjacent[node]) {
      if (distance.has(neighbor)) continue;
      distance.set(neighbor, distance.get(node) + 1);
      queue.push(neighbor);
    }
  }
  return distance;
}

function chooseSeeds(adjacent, available, preferred) {
  const candidates = [];
  for (const [offset, a] of available.entries()) {
    if (!adjacent[a].length) continue;
    const distance = distancesFrom(adjacent, a);
    for (const b of available.slice(offset + 1)) {
      if (!distance.has(b)) continue;
      candidates.push({
        a, b, size: distance.size, preferred: Number(a === preferred || b === preferred),
        distancePenalty: Math.abs(distance.get(b) - 2),
        imbalance: Math.abs(adjacent[a].length - adjacent[b].length),
        degreeSum: adjacent[a].length + adjacent[b].length,
      });
    }
  }
  return candidates.sort((a, b) => b.preferred - a.preferred || b.size - a.size || a.distancePenalty - b.distancePenalty
    || a.imbalance - b.imbalance || b.degreeSum - a.degreeSum)[0];
}

export function startSpread(bridges, online, now, preferredId) {
  const { roster, baseEdges } = bridges;
  const newEdges = bridges.links.map(({ a, b }) => [a, b]);
  const adjacent = Array.from({ length: roster.length }, () => []);
  for (const [a, b] of [...baseEdges, ...newEdges]) {
    adjacent[a].push(b);
    adjacent[b].push(a);
  }

  const available = roster.flatMap((id, index) => online.has(id) ? [index] : []);
  const seeds = chooseSeeds(adjacent, available, roster.indexOf(preferredId));
  if (!seeds) return null;
  const colors = roster.map(() => neutral);
  const [first, second] = randomInt(2) ? [seeds.a, seeds.b] : [seeds.b, seeds.a];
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
    roster, baseEdges, newEdges, adjacent, colors, codes,
    deadline: now + spreadDurationMs,
    cooldowns: roster.map(() => 0),
    encounters: [],
    ended: null,
  };
}

export function encounterProblem(game, a, b, now) {
  if (!game.adjacent[a].includes(b)) return 'Enter the code of one of your neighbours.';
  if (game.colors[a] === neutral) return 'You can start encounters once you have a colour.';
  if (game.colors[a] === game.colors[b]) return 'You already share the same idea.';
  if (game.encounters.some((event) => (event.a === a && event.b === b) || (event.a === b && event.b === a))) {
    return 'You have already played this neighbour.';
  }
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

  const prior = game.encounters.flatMap((event, eventIndex) => {
    if (event.a !== index && event.b !== index) return [];
    return [{ event, eventIndex, other: event.a === index ? event.b : event.a }];
  });
  const last = prior.at(-1);
  const ownSide = last?.event.a === index ? 0 : 1;
  const before = last?.event.before[ownSide];
  const played = new Set(prior.map(({ other }) => other));
  return {
    color: game.colors[index],
    code: game.codes[index],
    cooldown: Math.max(0, Math.ceil((game.cooldowns[index] - now) / 1000)),
    neighbours: game.adjacent[index].map((node) => ({
      name: players[game.roster[node]].name, color: game.colors[node], played: played.has(node),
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
