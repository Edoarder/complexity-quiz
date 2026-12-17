import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createQuizServer } from '../server.js';
import { encounterProblem, spreadEncounter, spreadState } from '../spread.js';

function apiClient(origin) {
  const cookies = new Map();
  return async (path, body) => {
    const headers = { Cookie: [...cookies.values()].join('; ') };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(origin + '/api/' + path, { method: body === undefined ? 'GET' : 'POST', headers, body: JSON.stringify(body) });
    const set = response.headers.get('set-cookie');
    if (set) cookies.set(set.split('=')[0], set.split(';')[0]);
    return { status: response.status, ...(await response.json()) };
  };
}

test('a participant resumes after leaving, a round transition, and a restart', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'complexity-test-'));
  let server;
  t.after(async () => {
    if (server?.listening) await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });

  async function start() {
    ({ server } = createQuizServer({ directory, hostKey: 'a-test-host-key' }));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return 'http://127.0.0.1:' + server.address().port;
  }

  let origin = await start();

  function browser() {
    let cookie = '';
    return async (path, body) => {
      const headers = { Cookie: cookie };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const response = await fetch(origin + path, { method: body === undefined ? 'GET' : 'POST', headers, body: JSON.stringify(body) });
      const set = response.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      return response.headers.get('content-type').includes('json')
        ? { status: response.status, ...(await response.json()) }
        : { status: response.status, text: await response.text() };
    };
  }

  const host = browser();
  const firstPhone = browser();
  const secondPhone = browser();
  const screen = browser();
  assert.equal((await screen('/')).status, 200);
  assert.equal((await firstPhone('/api/host/rooms', {})).status, 401);
  assert.equal((await host('/api/host/login', { key: 'a-test-host-key' })).status, 200);
  const created = await host('/api/host/rooms', {});
  assert.equal(created.status, 201);
  const { code } = created;
  const query = '?room=' + code;
  assert.match((await screen('/api/qr' + query)).text, /<svg/);
  assert.equal((await firstPhone('/api/player' + query)).player, null);
  assert.equal((await firstPhone('/api/join' + query, { nickname: 'Ada' })).status, 200);
  assert.equal((await firstPhone('/api/join' + query, { nickname: 'Ada twice' })).status, 200);
  assert.equal((await secondPhone('/api/player' + query)).player, null);
  const taken = await secondPhone('/api/join' + query, { nickname: '  aDA  ' });
  assert.equal(taken.status, 409);
  assert.match(taken.error, /already taken/);
  assert.equal((await secondPhone('/api/player' + query)).player, null);
  assert.equal((await secondPhone('/api/join' + query, { nickname: 'Ada L.' })).status, 200);
  assert.equal((await screen('/api/state' + query)).joined, 2);

  const phase = (action, round) => host('/api/host/phase' + query, { action, round });
  assert.equal((await phase('start', 0)).status, 200);
  assert.equal((await firstPhone('/api/answer' + query, { option: 'ready', round: 1 })).status, 200);
  const resume = await firstPhone('/api/player' + query);
  assert.equal(resume.answer, 'ready');
  assert.equal(resume.player.name, 'Ada');
  assert.equal((await screen('/api/state' + query)).results, null);

  assert.equal((await phase('reveal', 1)).status, 200);
  assert.deepEqual((await screen('/api/state' + query)).results, { ready: 1, moment: 0 });
  assert.equal((await phase('lobby', 1)).status, 200);
  assert.equal((await phase('start', 1)).status, 200);
  assert.equal((await firstPhone('/api/answer' + query, { option: 'ready', round: 1 })).status, 409);

  await new Promise((resolve) => server.close(resolve));
  origin = await start();
  const reconnected = await firstPhone('/api/player' + query);
  assert.equal(reconnected.player.name, 'Ada');
  assert.equal(reconnected.phase, 'round');
  assert.equal(reconnected.round, 2);
  assert.equal(reconnected.answer, null);
  assert.equal(reconnected.joined, 2);
  assert.equal((await firstPhone('/api/answer' + query, { option: 'moment', round: 2 })).status, 200);

  const invalidOrigin = await fetch(origin + '/api/host/login', {
    method: 'POST',
    headers: { Origin: 'https://other.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: 'a-test-host-key' }),
  });
  assert.equal(invalidOrigin.status, 403);
});

test('a room plays the estimation, bridge and idea games on the same roster', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'complexity-network-test-'));
  const { server } = createQuizServer({ directory, hostKey: 'network-test-key' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const origin = 'http://127.0.0.1:' + server.address().port;

  const host = apiClient(origin);
  const a = apiClient(origin);
  const b = apiClient(origin);
  const c = apiClient(origin);
  const d = apiClient(origin);
  await host('host/login', { key: 'network-test-key' });
  const { code } = await host('host/rooms', {});
  const query = '?room=' + code;
  const hostState = () => host('host/state' + query);
  const control = (body) => host('host/network' + query, body);
  assert.equal((await control({ action: 'open', round: 0 })).status, 200);
  assert.equal((await a('host/state' + query)).status, 401);

  const entries = [
    [a, 'Ada', { topic: 'cities', method: 'graph', material: 'other' }],
    [b, 'Bea', { topic: 'cities', method: 'graph', material: 'mobility' }],
    [c, 'Cam', { topic: 'other', method: 'graph', material: 'other' }],
  ];

  for (const [phone, nickname, profile] of entries) {
    const state = await phone('player' + query);
    assert.equal(state.questions.length, 3);
    await phone('join' + query, { nickname });
    assert.equal((await phone('profile' + query, { round: 1, profile })).status, 200);
  }
  assert.equal((await a('profile' + query, { round: 1, profile: { topic: 'cities' } })).status, 400);
  const setup = await hostState();
  assert.equal(setup.submitted, 3);
  assert.deepEqual(setup.participants, ['Ada', 'Bea', 'Cam'].map((name) => ({ name, online: true })));
  assert.equal(setup.rulesVisible, true);
  assert.equal((await a('host/rules' + query, { visible: false })).status, 401);
  assert.equal((await host('host/rules' + query, { visible: 'false' })).status, 400);
  assert.equal((await host('host/rules' + query, { visible: false })).status, 200);
  assert.equal((await b('player' + query)).rulesVisible, false);
  assert.equal((await b('state' + query)).profileSummary, undefined);
  assert.equal(setup.previews['match-1'].stats.triangles, 1);
  assert.deepEqual(setup.previews['match-2'].graph.edges, [[0, 1]]);
  assert.equal(setup.previews['match-2'].stats.isolates, 1);
  assert.equal((await b('player' + query)).profile.material, 'mobility');
  assert.equal((await b('player' + query)).previews, undefined);
  assert.equal((await control({ action: 'publish', round: 1, revision: 2, choice: 'match-2' })).status, 409);
  assert.equal((await control({ action: 'publish', round: 1, revision: setup.revision, choice: 'match-2' })).status, 200);
  const hidden = await b('state' + query);
  assert.equal(hidden.rulesVisible, false);
  assert.equal((await host('host/rules' + query, { visible: true })).status, 200);
  assert.equal((await b('state' + query)).rulesVisible, true);
  assert.equal(hidden.networkVisible, false);
  assert.equal(hidden.network, undefined);
  const { profileSummary } = hidden;
  assert.deepEqual((await b('player' + query)).profileSummary, profileSummary);
  assert.equal((await b('player' + query)).participants, undefined);
  assert.equal(profileSummary.total, 3);
  assert.deepEqual(profileSummary.questions.map(({ label }) => label), [
    'What do you study?', 'What methods do you use?', 'What do you work with?',
  ]);
  assert.deepEqual(profileSummary.questions.map(({ options }) => options.filter(({ count }) => count)), [
    [{ label: 'Cities, mobility, transport & energy', count: 2 }, { label: 'Other', count: 1 }],
    [{ label: 'Network analysis & graph algorithms', count: 3 }],
    [{ label: 'Maps, mobility traces & sensor data', count: 1 }, { label: 'Other', count: 2 }],
  ]);
  assert.ok(profileSummary.questions.every(({ options }) => options.some(({ count }) => count === 0)));
  assert.equal((await b('player' + query)).network, undefined);
  const privateGraph = await hostState();
  assert.equal(privateGraph.submitted, 3);
  assert.equal(privateGraph.networkVisible, false);
  assert.deepEqual(privateGraph.network, { nodeCount: 3, edges: [[0, 1]], source: 'match-2' });
  assert.equal((await b('host/network' + query, { action: 'show', round: 1 })).status, 401);
  assert.equal((await control({ action: 'show', round: 1 })).status, 200);
  assert.deepEqual((await b('state' + query)).network, { nodeCount: 3, edges: [[0, 1]], source: 'match-2' });
  assert.equal((await control({ action: 'hide', round: 1 })).status, 200);
  assert.equal((await b('state' + query)).network, undefined);
  assert.deepEqual((await hostState()).network, privateGraph.network);
  assert.equal((await b('profile' + query, { round: 1, profile: entries[1][2] })).status, 409);
  assert.equal((await control({ action: 'reopen', round: 1 })).status, 200);
  const reopened = await hostState();
  assert.equal(reopened.submitted, 3);
  assert.equal((await c('state' + query)).profileSummary, undefined);
  await d('player' + query);
  await d('join' + query, { nickname: 'Dora' });
  assert.equal((await d('profile' + query, {
    round: 2, profile: { topic: 'brain', method: 'theory', material: 'equations' },
  })).status, 200);
  assert.equal((await control({ action: 'publish', round: 2, revision: reopened.revision + 1, choice: 'fallback' })).status, 200);
  const backup = await c('state' + query);
  assert.equal(backup.networkSource, 'fallback');
  assert.equal(backup.networkVisible, false);
  assert.equal(backup.profileSummary.total, 4);
  assert.ok(backup.profileSummary.questions.every(({ options }) =>
    options.reduce((total, { count }) => total + count, 0) === 4));
  assert.equal((await control({ action: 'show', round: 2 })).status, 200);
  assert.equal((await c('state' + query)).network.nodeCount, 24);

  const estimateHost = (action, round) => host('host/estimation' + query, { action, round });
  const vote = (phone, round, values) => phone('estimate' + query, { round, values });
  assert.equal((await a('host/estimation' + query, { action: 'start', round: 2 })).status, 401);
  assert.equal((await estimateHost('start', 2)).status, 200);
  assert.equal((await c('state' + query)).networkVisible, false);
  assert.equal((await c('state' + query)).profileSummary, undefined);
  assert.equal((await hostState()).network.nodeCount, 24);
  const fractionalLinks = await vote(a, 3, { links: 0.5 });
  assert.equal(fractionalLinks.status, 400);
  assert.equal(fractionalLinks.error, 'Links needs a non-negative whole number.');
  assert.equal((await vote(a, 3, { links: 300 })).status, 200);
  assert.equal((await hostState()).submitted, 1);
  assert.equal((await a('player' + query)).estimate.links, 300);
  assert.equal((await vote(a, 3, { links: 30 })).status, 200);
  assert.equal((await vote(b, 3, { links: 34 })).status, 200);
  const open = await c('state' + query);
  assert.equal(open.submitted, 2);
  assert.equal(open.estimation.reveal, null);
  assert.equal(open.estimation.exact, undefined);
  assert.equal((await a('player' + query)).estimate.links, 30);
  assert.equal((await c('player' + query)).estimate, null);

  assert.equal((await estimateHost('reveal', 3)).status, 200);
  const links = (await c('state' + query)).estimation.reveal;
  assert.equal(links.count, 2);
  assert.deepEqual(links.fields[0], {
    label: 'Links', decimal: false, exact: 33, mean: 32, difference: -1,
    distribution: [[30, 1], [34, 1]],
  });
  assert.deepEqual((await a('player' + query)).estimate, { links: 30 });
  assert.deepEqual((await b('player' + query)).estimate, { links: 34 });
  assert.equal((await c('player' + query)).estimate, null);
  assert.equal((await c('state' + query)).estimate, undefined);
  assert.equal((await hostState()).estimate, undefined);
  assert.equal((await vote(a, 3, { links: 31 })).status, 409);
  assert.equal((await control({ action: 'show', round: 3 })).status, 200);
  assert.equal((await c('state' + query)).networkVisible, true);
  assert.equal((await estimateHost('next', 3)).status, 200);
  assert.equal((await a('player' + query)).estimate, null);
  assert.equal((await c('state' + query)).networkVisible, false);
  assert.equal((await control({ action: 'show', round: 3 })).status, 409);
  assert.equal((await vote(a, 3, { links: 31 })).status, 409);
  assert.equal((await estimateHost('reveal', 4)).status, 200);
  const triangles = (await c('state' + query)).estimation.reveal;
  assert.equal(triangles.fields[0].exact, 8);
  assert.equal(triangles.fields[0].mean, null);
  assert.equal((await estimateHost('next', 4)).status, 200);
  assert.equal((await vote(b, 5, { components: 2 })).status, 200);
  assert.equal((await vote(d, 5, { components: 0 })).status, 200);
  assert.equal((await estimateHost('reveal', 5)).status, 200);
  assert.equal((await c('state' + query)).estimation.reveal.fields[0].exact, 3);
  assert.deepEqual((await d('player' + query)).estimate, { components: 0 });
  assert.equal((await estimateHost('next', 5)).status, 200);
  assert.equal((await vote(a, 6, { 'max-degree': 4 })).status, 400);
  assert.equal((await vote(a, 6, { 'max-degree': 4, 'mean-degree': 2.5 })).status, 200);
  assert.equal((await estimateHost('reveal', 6)).status, 200);
  const degrees = (await c('state' + query)).estimation.reveal;
  assert.deepEqual(degrees.fields.map((field) => field.exact), [4, 2.75]);
  assert.deepEqual((await a('player' + query)).estimate, { 'max-degree': 4, 'mean-degree': 2.5 });
  assert.equal((await estimateHost('next', 6)).status, 200);
  assert.deepEqual((await c('state' + query)).estimation.focus, []);
  assert.equal((await control({ action: 'show', round: 7 })).status, 200);
  const diameter = (await c('state' + query)).estimation;
  assert.equal(diameter.focus.length, 18);
  assert.equal(diameter.reveal, null);
  assert.equal((await vote(b, 7, { diameter: 9 })).status, 200);
  assert.equal((await estimateHost('reveal', 7)).status, 200);
  assert.equal((await estimateHost('next', 7)).status, 200);
  const summary = await c('state' + query);
  assert.equal(summary.phase, 'estimate-summary');
  assert.equal(summary.estimation.summary.length, 5);
  assert.equal(summary.estimation.summary[4].fields[0].exact, 10);
  assert.equal(summary.network, undefined);
  assert.equal((await hostState()).network.nodeCount, 24);
  const bridgeHost = (action) => host('host/bridges' + query, { action, round: action === 'start' ? 7 : 8 });
  const bridge = (phone, action, fields) => phone('bridge' + query, { action, round: 8, ...fields });
  assert.equal((await bridgeHost('start')).status, 200);
  const beginning = (await c('state' + query)).bridges;
  assert.equal(beginning.source, 'participants');
  assert.equal(beginning.graph.nodeCount, 4);
  assert.equal(beginning.before, 0);
  assert.equal(beginning.eligible, 2);
  const sameTopic = 'Bea';
  const partner = '  dORA ';
  assert.equal((await bridge(a, 'propose', { partner: sameTopic, idea: 'Same theme.' })).status, 409);
  assert.equal((await bridge(a, 'propose', { partner, idea: ' ' })).status, 400);
  const idea = 'Test how commuter flows affect local information spread.';
  assert.equal((await bridge(a, 'propose', { partner, idea })).status, 200);
  const request = (await d('player' + query)).bridgePlayer.pair;
  assert.equal(request.state, 'incoming');
  assert.deepEqual(request.ideas, [idea]);
  assert.equal((await a('player' + query)).bridgePlayer.pair.state, 'outgoing');
  assert.equal((await c('player' + query)).bridgePlayer.pair, null);
  assert.equal((await bridge(a, 'confirm', { proposal: request.id })).status, 409);
  assert.equal((await bridge(c, 'propose', { partner, idea })).status, 409);
  assert.equal((await bridge(d, 'confirm', { proposal: request.id, partner: 'Ada' })).status, 400);
  const replyIdea = 'Compare commuter flows with the spread of local news.';
  assert.equal((await bridge(d, 'confirm', { proposal: request.id, partner: 'Cam', idea: replyIdea })).status, 409);
  assert.equal((await c('state' + query)).bridges.count, 0);
  assert.equal((await bridge(d, 'confirm', { proposal: request.id, partner: 'Ada', idea: replyIdea })).status, 200);
  assert.equal((await bridge(d, 'confirm', { proposal: request.id })).status, 409);
  const accepted = (await a('player' + query)).bridgePlayer.pair;
  assert.equal(accepted.state, 'accepted');
  assert.deepEqual(accepted.ideas, [idea, replyIdea]);
  const played = (await c('state' + query)).bridges;
  assert.equal(played.after, 2);
  assert.equal(played.ideas, null);
  assert.equal((await hostState()).bridgeIdeas[0].idea, idea);
  assert.equal((await bridgeHost('finish')).status, 200);
  assert.equal((await bridge(c, 'propose', { partner, idea })).status, 409);
  assert.equal((await bridgeHost('show')).status, 200);
  assert.deepEqual((await c('state' + query)).bridges.ideas, [idea, replyIdea]);
  assert.equal((await c('host/bridge-ideas' + query)).status, 401);
  const exportedIdeas = [idea, replyIdea].map((idea) => ({ idea, participants: ['Ada', 'Dora'] }));
  assert.deepEqual((await host('host/bridge-ideas' + query)).ideas, exportedIdeas);
  assert.equal((await bridgeHost('hide')).status, 200);
  assert.equal((await c('state' + query)).bridges.ideas, null);

  assert.equal((await a('host/spread' + query, { action: 'start', round: 8 })).status, 401);
  assert.equal((await host('host/spread' + query, { action: 'start', round: 8, blueSeed: 1, redSeed: 3 })).status, 200);
  const started = (await c('state' + query)).spread;
  assert.deepEqual(started.counts, { blue: 1, red: 1, neutral: 2 });
  assert.deepEqual(started.graph.bridges, [[0, 3]]);
  assert.deepEqual(started.graph.colors, ['neutral', 'blue', 'neutral', 'red']);
  assert.equal(started.codes, undefined);
  const ada = (await a('player' + query)).spreadPlayer;
  const bea = (await b('player' + query)).spreadPlayer;
  const cam = (await c('player' + query)).spreadPlayer;
  assert.equal(ada.color, 'neutral');
  assert.deepEqual(ada.neighbours.map(({ name }) => name).sort(), ['Bea', 'Dora']);
  assert.ok(ada.neighbours.every((neighbour) => !Object.hasOwn(neighbour, 'code')));
  const dora = (await d('player' + query)).spreadPlayer;
  const spreadCodes = [ada, bea, cam, dora].map(({ code }) => code);
  assert.equal(new Set(spreadCodes).size, 4);
  assert.ok(spreadCodes.every((code) => /^[0-9]{2}$/.test(code)));
  assert.equal((await a('spread' + query, { round: 9, partner: bea.code })).status, 409);
  assert.equal((await b('spread' + query, { round: 9, partner: cam.code })).status, 409);
  assert.equal((await b('spread' + query, { round: 8, partner: ada.code })).status, 409);
  assert.equal((await b('spread' + query, { round: 9, partner: ada.code })).status, 200);
  const adaAfter = (await a('player' + query)).spreadPlayer;
  const beaAfter = (await b('player' + query)).spreadPlayer;
  assert.equal(adaAfter.color, beaAfter.color);
  assert.equal(adaAfter.last.winner, beaAfter.last.winner);
  assert.equal(adaAfter.last.number, beaAfter.last.number);
  assert.equal(beaAfter.last.blueBelow, bea.color === 'blue');
  assert.equal(adaAfter.last.blueBelow, bea.color === 'red');
  assert.ok(adaAfter.last.age >= 0);
  assert.ok(beaAfter.last.age >= 0);
  assert.deepEqual(adaAfter.last.support, { blue: 1, red: 1, neutral: 1 });
  assert.equal((await b('spread' + query, { round: 9, partner: ada.code })).status, 409);
  const spread = await c('state' + query);
  assert.equal(spread.spread.eventCount, 1);
  assert.equal(spread.spread.counts.neutral, 1);
  if (spread.phase === 'spread') {
    assert.equal((await host('host/spread' + query, { action: 'finish', round: 9 })).status, 200);
  } else {
    assert.equal(spread.spread.ended, 'extinction');
  }
  const outcome = await c('state' + query);
  assert.equal(outcome.phase, 'spread-result');
  assert.equal(outcome.spread.winner, adaAfter.color);
  assert.deepEqual((await host('host/bridge-ideas' + query)).ideas, exportedIdeas);
  assert.equal((await a('host/game-export' + query)).status, 401);
  const data = await host('host/game-export' + query);
  assert.equal(data.schemaVersion, 1);
  assert.deepEqual(data.participants.map(({ id, name }) => [id, name]), [
    ['P1', 'Ada'], ['P2', 'Bea'], ['P3', 'Cam'], ['P4', 'Dora'],
  ]);
  assert.deepEqual(data.events.filter(({ type, actor, question }) =>
    type === 'estimate-submitted' && actor === 'P1' && question === 1).map(({ values }) => values.links), [300, 30]);
  assert.deepEqual(data.events.find(({ type }) => type === 'estimate-revealed').votes, {
    P1: { links: 30 }, P2: { links: 34 },
  });
  assert.equal(data.events.find(({ type }) => type === 'bridge-proposed').idea, idea);
  assert.equal(data.events.find(({ type }) => type === 'bridge-confirmed').idea, replyIdea);
  assert.equal(data.spread.encounters[0].initiator, 'P2');
  assert.equal(data.spread.encounters[0].target, 'P1');
  assert.equal(data.spread.encounters[0].winner, adaAfter.color);
  assert.ok(Number.isFinite(Date.parse(data.spread.encounters[0].at)));
  assert.ok(data.events.every(({ at }) => Number.isFinite(Date.parse(at))));
  assert.equal(data.spread.codes, undefined);
  assert.doesNotMatch(JSON.stringify(data), /"[a-f0-9]{40}"/);
});

test('the optional second bridge round carries over confirmed links and gives each player a new turn', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'complexity-bridges-test-'));
  const { server } = createQuizServer({ directory, hostKey: 'bridges-test-key' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const [host, a, b, c, d] = Array.from({ length: 5 }, () => apiClient(origin));
  await host('host/login', { key: 'bridges-test-key' });
  const { code } = await host('host/rooms', {});
  const query = '?room=' + code;
  const control = (action, round) => host('host/bridges' + query, { action, round });
  const player = async (phone) => (await phone('player' + query)).bridgePlayer;
  const bridge = (phone, action, round, fields) => phone('bridge' + query, { action, round, ...fields });
  const summary = async () => (await host('host/state' + query)).bridges;

  await host('host/network' + query, { action: 'open', round: 0 });
  for (const [phone, nickname] of [[a, 'Ada'], [b, 'Bea'], [c, 'Cam'], [d, 'Dora']]) {
    assert.equal((await phone('join' + query, { nickname })).status, 200);
  }
  await host('host/network' + query, { action: 'publish', round: 1, revision: 0, choice: 'fallback' });
  assert.equal((await control('start', 1)).status, 200);
  assert.equal((await control('next-round', 2)).status, 409);

  const firstIdea = 'Study how two communities exchange ideas.';
  assert.equal((await bridge(a, 'propose', 2, { partner: 'Bea', idea: firstIdea })).status, 200);
  assert.equal((await bridge(b, 'confirm', 2, { proposal: (await player(b)).pair.id, partner: 'Ada', idea: firstIdea })).status, 200);
  assert.equal((await bridge(c, 'propose', 2, { partner: 'Dora', idea: 'An unconfirmed idea.' })).status, 200);
  const pending = (await player(d)).pair.id;
  assert.equal((await control('finish', 2)).status, 200);
  assert.equal((await control('show', 2)).status, 200);
  const first = await summary();
  assert.deepEqual([first.number, first.componentsBefore, first.componentsAfter], [1, 4, 3]);
  assert.deepEqual(first.ideas, [firstIdea]);

  assert.equal((await control('next-round', 2)).status, 200);
  const opened = await summary();
  assert.deepEqual([opened.number, opened.roundCount, opened.count], [2, 0, 1]);
  assert.deepEqual([opened.componentsBefore, opened.componentsAfter, opened.before], [3, 3, first.after]);
  assert.ok(opened.seconds > 350);
  assert.equal(opened.ideas, null);
  assert.deepEqual(await player(a), { pair: null, unlinked: ['Cam', 'Dora'].map((name) => ({ name, reason: null })) });
  assert.deepEqual((await player(d)).unlinked.map(({ name }) => name), ['Ada', 'Bea', 'Cam']);
  assert.equal((await bridge(d, 'confirm', 3, { proposal: pending })).status, 409);
  const secondIdea = 'Compare how information moves through the two groups.';
  assert.equal((await bridge(b, 'propose', 2, { partner: 'Cam', idea: secondIdea })).status, 409);
  assert.match((await bridge(b, 'propose', 3, { partner: 'Ada', idea: secondIdea })).error, /already linked/);
  const mutual = await Promise.all([
    bridge(b, 'propose', 3, { partner: 'Cam', idea: secondIdea }),
    bridge(c, 'propose', 3, { partner: 'Bea', idea: secondIdea }),
  ]);
  assert.deepEqual(mutual.map(({ status }) => status), [200, 200]);
  assert.match((await bridge(c, 'propose', 3, { partner: 'Dora', idea: secondIdea })).error, /this round/);

  assert.equal((await control('finish', 3)).status, 200);
  assert.equal((await control('next-round', 3)).status, 409);
  assert.equal((await control('show', 3)).status, 200);
  const second = await summary();
  assert.deepEqual([second.roundCount, second.count, second.spotlightIndex], [1, 2, 1]);
  assert.deepEqual([second.componentsBefore, second.componentsAfter, second.after], [3, 2, 3]);
  assert.deepEqual(second.ideas, [firstIdea, secondIdea]);
  const hostLink = (client, from, to) => client('host/bridges' + query, { action: 'add-link', round: 3, from, to });
  assert.equal((await hostLink(a, 2, 3)).status, 401);
  assert.equal((await hostLink(host, 0, 2)).status, 409);
  assert.equal((await hostLink(host, 2, 3)).status, 200);
  assert.equal((await hostLink(host, 2, 3)).status, 409);
  assert.equal((await summary()).componentsAfter, 1);
  assert.equal((await summary()).roundHostLinks, 1);
  assert.equal((await summary()).firstBridgeGain, second.firstBridgeGain);
  const spreadCommand = (action, round, fields) => host('host/spread' + query, { action, round, ...fields });
  assert.equal((await spreadCommand('start', 3, { blueSeed: 0, redSeed: 0 })).status, 409);
  assert.equal((await spreadCommand('start', 3, { minutes: 0 })).status, 400);
  const { spreadSetup } = await host('host/state' + query);
  assert.equal(spreadSetup.defaultMinutes, 6);
  assert.equal(spreadSetup.components.length, 1);
  const startTime = Date.now();
  const clock = t.mock.method(Date, 'now', () => startTime);
  assert.equal((await spreadCommand('start', 3, { minutes: 2, blueSeed: 0, redSeed: 3 })).status, 200);
  const started = (await a('player' + query)).spread;
  assert.deepEqual(started.graph.bridges, [[0, 1], [1, 2], [2, 3]]);
  assert.deepEqual(started.graph.colors, ['blue', 'neutral', 'neutral', 'red']);
  assert.equal(started.seconds, 120);
  clock.mock.mockImplementation(() => startTime + 60_000);
  assert.equal((await spreadCommand('extend', 4, { minutes: 0 })).status, 400);
  assert.equal((await spreadCommand('extend', 4, { minutes: 3 })).status, 200);
  assert.equal((await a('player' + query)).spread.seconds, 240);
  clock.mock.mockImplementation(() => startTime + 300_000);
  assert.equal((await a('player' + query)).spread.ended, 'time');
  assert.equal((await spreadCommand('extend', 4, { minutes: 1 })).status, 409);
  const exported = await host('host/game-export' + query);
  assert.deepEqual(exported.bridges.hostLinks, [[2, 3]]);
  assert.equal(exported.events.find(({ type }) => type === 'bridge-host-link').target, 'P4');
  assert.equal(exported.events.find(({ type }) => type === 'contagion-extended').addedMinutes, 3);
  assert.deepEqual((await host('host/bridge-ideas' + query)).ideas.map(({ idea }) => idea), [firstIdea, secondIdea]);
});

test('one browser can play all three games with eight simulated participants', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'complexity-demo-test-'));
  const { server } = createQuizServer({ directory, hostKey: 'workshop-only' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const solo = apiClient(origin);
  const organizer = apiClient(origin);
  await organizer('host/login', { key: 'workshop-only' });
  const real = await organizer('host/rooms', {});
  const created = await solo('demo', {});
  assert.equal(created.status, 201);
  const query = '?room=' + created.code;
  const host = () => solo('host/state' + query);
  const player = () => solo('player' + query);
  const action = (path, command, round, fields) => solo('host/' + path + query, { action: command, round, ...fields });
  assert.equal((await solo('host/rooms')).status, 401);
  assert.equal((await solo('host/state?room=' + real.code)).status, 401);
  assert.equal((await organizer('host/state' + query)).status, 404);
  assert.equal((await organizer('player' + query)).status, 404);
  assert.deepEqual((await organizer('host/rooms')).rooms, [real.code]);
  assert.equal((await host()).joined, 8);
  assert.equal((await host()).rulesVisible, true);
  assert.equal((await solo('join' + query, { nickname: 'Guest' })).status, 200);
  assert.equal((await action('network', 'open', 0)).status, 200);
  const profile = { topic: 'networks', method: 'simulation', material: 'biological' };
  assert.equal((await player()).submitted, 8);
  assert.equal((await solo('profile' + query, { round: 1, profile })).status, 200);
  const { revision } = await host();
  assert.equal((await action('network', 'publish', 1, { choice: 'match-1', revision })).status, 200);
  assert.equal((await solo('state' + query)).profileSummary.total, 9);

  assert.equal((await action('estimation', 'start', 1)).status, 200);
  for (let round = 2; round <= 6; round++) {
    const state = await player();
    assert.equal(state.submitted, 8);
    const values = Object.fromEntries(state.estimation.question.fields.map(({ id }) => [id, 1]));
    assert.equal((await solo('estimate' + query, { round, values })).status, 200);
    assert.equal((await action('estimation', 'reveal', round)).status, 200);
    assert.equal((await host()).estimation.reveal.count, 9);
    assert.equal((await action('estimation', 'next', round)).status, 200);
  }
  assert.equal((await host()).phase, 'estimate-summary');

  assert.equal((await action('bridges', 'start', 6)).status, 200);
  const [partner] = (await player()).demoPartners;
  assert.ok(partner);
  const idea = 'Compare research profiles across communities.';
  assert.equal((await solo('bridge' + query, { action: 'propose', round: 7, partner, idea })).status, 200);
  assert.equal((await player()).bridgePlayer.pair.state, 'outgoing');
  const waitUntil = Date.now() + 4000;
  let pair;
  do {
    await new Promise((resolve) => setTimeout(resolve, 150));
    pair = (await player()).bridgePlayer.pair;
  } while (pair.state !== 'accepted' && Date.now() < waitUntil);
  assert.equal(pair.state, 'accepted');
  assert.equal(pair.partner, partner);
  assert.equal(pair.ideas[0], idea);
  assert.equal((await action('bridges', 'finish', 7)).status, 200);
  assert.equal((await action('bridges', 'next-round', 7)).status, 200);
  assert.ok((await player()).demoPartners.length);
  assert.equal((await action('bridges', 'finish', 8)).status, 200);
  assert.equal((await action('spread', 'start', 8)).status, 200);

  const contagion = (await player()).spreadPlayer;
  assert.notEqual(contagion.color, 'neutral');
  const neighbour = contagion.neighbours.find(({ color }) => color === 'neutral');
  assert.match(neighbour.code, /^\d{2}$/);
  assert.equal((await solo('spread' + query, { round: 9, partner: neighbour.code })).status, 200);
  assert.equal((await player()).spreadPlayer.last.number, 1);
  if ((await host()).phase === 'spread') assert.equal((await action('spread', 'simulate', 9)).status, 200);
  if ((await host()).phase === 'spread') assert.equal((await action('spread', 'finish', 9)).status, 200);
  assert.equal((await host()).phase, 'spread-result');
  assert.equal((await solo('demo', {})).status, 201);
  assert.equal((await solo('state' + query)).status, 404);
});

test('local red support can reverse a blue encounter with a neutral node', () => {
  const game = {
    roster: ['a', 'b', 'c', 'd', 'e'],
    baseEdges: [[0, 1], [1, 2], [0, 2], [1, 3], [0, 4]],
    newEdges: [],
    adjacent: [[1, 2, 4], [0, 2, 3], [0, 1], [1], [0]],
    colors: ['blue', 'neutral', 'red', 'red', 'neutral'],
    cooldowns: [0, 0, 0, 0, 0],
    encounters: [],
    deadline: 360_000,
  };
  assert.equal(encounterProblem(game, 0, 1, 1000), null);
  const outcome = spreadEncounter(game, 0, 1, 1000, (total) => {
    assert.equal(total, 3);
    return 1;
  });
  assert.deepEqual(outcome.encounters[0].support, { blue: 1, red: 2, neutral: 2 });
  assert.deepEqual(outcome.colors, ['red', 'red', 'red', 'red', 'neutral']);
  assert.deepEqual(outcome.cooldowns, [8000, 8000, 0, 0, 0]);
  assert.match(encounterProblem(outcome, 0, 4, 7999), /cooldown/);
  assert.equal(encounterProblem(outcome, 0, 4, 8000), null);
  assert.equal(outcome.ended, 'extinction');
  assert.equal(spreadState(outcome, 1000).winner, 'red');
});

test('a pair can play again when their colours differ after cooldown', () => {
  const game = {
    colors: ['blue', 'neutral', 'red', 'red'],
    adjacent: [[1], [0, 2], [1, 3], [2]],
    cooldowns: [0, 0, 0, 0],
    encounters: [],
  };
  const first = spreadEncounter(game, 0, 1, 1000, () => 0);
  assert.match(encounterProblem(first, 0, 1, 8000), /same idea/);
  assert.equal(encounterProblem(first, 2, 1, 8000), null);
  const switched = spreadEncounter(first, 2, 1, 8000, (total) => total - 1);
  assert.match(encounterProblem(switched, 0, 1, 14_999), /cooldown/);
  assert.equal(encounterProblem(switched, 0, 1, 15_000), null);
  const replayed = spreadEncounter(switched, 0, 1, 15_000, () => 0);
  assert.deepEqual(replayed.encounters.map(({ a, b }) => [a, b]), [[0, 1], [2, 1], [0, 1]]);
});
