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
