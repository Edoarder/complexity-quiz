import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createQuizServer } from '../server.js';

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
  await secondPhone('/api/join' + query, { nickname: 'Alan' });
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

test('a frozen network carries a private setup through all five collective estimation rounds', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'complexity-network-test-'));
  const { server } = createQuizServer({ directory, hostKey: 'network-test-key' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const origin = 'http://127.0.0.1:' + server.address().port;

  function client() {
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
  const host = client();
  const a = client();
  const b = client();
  const c = client();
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
  assert.equal(setup.previews['match-1'].stats.triangles, 1);
  assert.deepEqual(setup.previews['match-2'].graph.edges, [[0, 1]]);
  assert.equal(setup.previews['match-2'].stats.isolates, 1);
  assert.equal((await b('player' + query)).profile.material, 'mobility');
  assert.equal((await b('player' + query)).previews, undefined);
  assert.equal((await control({ action: 'publish', round: 1, revision: 2, choice: 'match-2' })).status, 409);
  assert.equal((await control({ action: 'publish', round: 1, revision: setup.revision, choice: 'match-2' })).status, 200);
  assert.deepEqual((await b('state' + query)).network, { nodeCount: 3, edges: [[0, 1]], source: 'match-2' });
  assert.equal((await b('profile' + query, { round: 1, profile: entries[1][2] })).status, 409);
  assert.equal((await control({ action: 'reopen', round: 1 })).status, 200);
  const reopened = await hostState();
  assert.equal(reopened.submitted, 3);
  assert.equal((await control({ action: 'publish', round: 2, revision: reopened.revision, choice: 'fallback' })).status, 200);
  assert.equal((await c('state' + query)).network.nodeCount, 24);

  const estimateHost = (action, round) => host('host/estimation' + query, { action, round });
  const vote = (phone, round, values) => phone('estimate' + query, { round, values });
  assert.equal((await a('host/estimation' + query, { action: 'start', round: 2 })).status, 401);
  assert.equal((await estimateHost('start', 2)).status, 200);
  assert.equal((await vote(a, 3, { links: 0.5 })).status, 400);
  assert.equal((await vote(a, 3, { links: 29 })).status, 200);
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
  assert.equal((await vote(a, 3, { links: 31 })).status, 409);
  assert.equal((await estimateHost('next', 3)).status, 200);
  assert.equal((await vote(a, 3, { links: 31 })).status, 409);
  assert.equal((await estimateHost('reveal', 4)).status, 200);
  const triangles = (await c('state' + query)).estimation.reveal;
  assert.equal(triangles.fields[0].exact, 8);
  assert.equal(triangles.fields[0].mean, null);
  assert.equal((await estimateHost('next', 4)).status, 200);
  assert.equal((await vote(b, 5, { components: 2 })).status, 200);
  assert.equal((await estimateHost('reveal', 5)).status, 200);
  assert.equal((await c('state' + query)).estimation.reveal.fields[0].exact, 3);
  assert.equal((await estimateHost('next', 5)).status, 200);
  assert.equal((await vote(a, 6, { 'max-degree': 4 })).status, 400);
  assert.equal((await vote(a, 6, { 'max-degree': 4, 'mean-degree': 2.5 })).status, 200);
  assert.equal((await estimateHost('reveal', 6)).status, 200);
  const degrees = (await c('state' + query)).estimation.reveal;
  assert.deepEqual(degrees.fields.map((field) => field.exact), [4, 2.75]);
  assert.equal((await estimateHost('next', 6)).status, 200);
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
  assert.deepEqual(summary.network, (await b('state' + query)).network);
  assert.equal((await estimateHost('back', 7)).status, 200);
  assert.equal((await c('state' + query)).phase, 'network');
});
