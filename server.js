import http from 'node:http';
import { randomBytes, randomInt, createHmac, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { readyCheck } from './rounds.js';
import { networkQuestions, validProfile, summarizeProfiles, networkPreviews, measureNetwork } from './network.js';
import {
  startBridges, startSecondBridgeRound, normalizeIdea, bridgeEligibility, pendingBridge, confirmBridge,
  bridgeSummary, bridgeComponents, bridgePlayerState, bridgeIdeas, ideaLimit,
} from './bridges.js';
import { startSpread, spreadCodeCount, spreadDurationMs, encounterProblem, spreadEncounter, spreadState, spreadPlayer } from './spread.js';
import { estimateQuestions, estimateError, revealEstimates } from './estimation.js';
import { exportGame } from './game-export.js';
import { demoPlayers, demoProfiles, demoVotes, demoBridgeTargets, seedDemoBridges, demoReplyIdea, simulateEncounter } from './demo.js';

const publicDirectory = fileURLToPath(new URL('./public/', import.meta.url));
const assets = new Map([
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/estimate.js', ['estimate.js', 'text/javascript; charset=utf-8']],
  ['/graph.js', ['graph.js', 'text/javascript; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
]);
const pages = new Map([['/', 'screen'], ['/screen', 'screen'], ['/play', 'play'], ['/host', 'host']]);
const aliveFor = 15_000;
const demoLifetime = 2 * 60 * 60 * 1000;
const demoLimit = 100;
const graphDisplayPhases = new Set(['network', 'estimate', 'estimate-result']);
const codePattern = /^[A-Z2-9]{6}$/;
const roomAlphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function nameKey(value) {
  return typeof value === 'string' ? value.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase() : '';
}

function nameOwner(players, name) {
  const key = nameKey(name);
  return Object.values(players).find((player) => nameKey(player.name) === key);
}

function namedBridgeIdeas(room) {
  return room.bridges.links.flatMap((bridge) => {
    const participants = [bridge.a, bridge.b].map((index) => room.players[room.bridges.roster[index]].name);
    return bridgeIdeas(bridge).map((idea) => ({ idea, participants }));
  });
}

function sameSecret(a, b) {
  const x = Buffer.from(a ?? '');
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function cookie(req, name) {
  return req.headers.cookie?.split('; ').find((value) => value.startsWith(name + '='))?.slice(name.length + 1);
}

function setCookie(res, name, value, secure) {
  res.setHeader('Set-Cookie', name + '=' + value + '; Path=/; Max-Age=604800; HttpOnly; SameSite=Lax' + (secure ? '; Secure' : ''));
}

function reply(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function spreadDeadline(now, minutes) {
  const deadline = now + minutes * 60_000;
  if (!Number.isSafeInteger(minutes) || minutes < 1 || deadline > 8.64e15) {
    fail(400, 'Enter a positive whole number of minutes.');
  }
  return deadline;
}

async function bodyOf(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
    fail(415, 'Expected JSON.');
  }
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (Buffer.byteLength(body) > 4096) fail(413, 'Request is too large.');
  }
  let data;
  try {
    data = JSON.parse(body);
  } catch {
    fail(400, 'Invalid JSON.');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail(400, 'Invalid request.');
  return data;
}

function readRooms(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

export function createQuizServer({
  directory = process.env.QUIZ_DATA_DIR || 'data',
  hostKey = process.env.QUIZ_HOST_KEY || randomBytes(9).toString('base64url'),
  publicOrigin = process.env.PUBLIC_ORIGIN,
} = {}) {
  const dataDirectory = resolve(directory);
  mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
  const stateFile = join(dataDirectory, 'rooms.json');
  let rooms = readRooms(stateFile);
  const demos = new Map();
  const presence = new Map();
  const previewCache = new WeakMap();
  const bridgeCache = new WeakMap();
  const hostSession = createHmac('sha256', hostKey).update('complexity-quiz-host-v1').digest('hex');
  const originOverride = publicOrigin ? new URL(publicOrigin).origin : undefined;
  const page = readFileSync(join(publicDirectory, 'index.html'), 'utf8');
  const assetContents = new Map([...assets].map(([url, [file, type]]) => [url, [readFileSync(join(publicDirectory, file)), type]]));

  function saveRoom(room, event) {
    const previous = demos.get(room.code)?.room ?? rooms[room.code];
    const at = Date.now();
    const entries = [];
    if (event) entries.push({ ...event, at, phase: room.phase, round: room.round });
    if (!previous || previous.phase !== room.phase || previous.round !== room.round) {
      entries.push({
        type: previous ? 'phase-changed' : 'room-created', at, phase: room.phase, round: room.round,
        ...(previous ? { from: previous.phase } : {}),
      });
    }
    if (entries.length) room = { ...room, history: [...(previous?.history ?? []), ...entries] };
    if (room.demo) {
      demos.get(room.code).room = room;
      return room;
    }
    const next = { ...rooms, [room.code]: room };
    writeFileSync(stateFile + '.tmp', JSON.stringify(next), { mode: 0o600 });
    renameSync(stateFile + '.tmp', stateFile);
    rooms = next;
    return room;
  }

  function newRoom() {
    let code;
    do {
      code = Array.from({ length: 6 }, () => roomAlphabet[randomInt(roomAlphabet.length)]).join('');
    } while (rooms[code] || demos.has(code));
    return { code, phase: 'lobby', round: 0, players: {}, answers: {} };
  }

  function getRoom(req, code) {
    const demo = demos.get(code);
    if (demo) requireDemo(req, demo);
    const room = demo?.room ?? rooms[code];
    if (!codePattern.test(code) || !room) fail(404, 'Room not found. Check the code or scan the QR again.');
    const now = Date.now();
    if (room.phase === 'bridges' && now >= room.bridges.deadline) {
      const completed = { ...room, phase: 'bridges-result', bridges: { ...room.bridges, pending: [] } };
      return saveRoom(completed, { type: 'bridge-round-closed', reason: 'time', bridgeRound: room.bridges.number ?? 1,
        deadline: new Date(room.bridges.deadline).toISOString(), metrics: bridgeSummary(room.bridges) });
    }
    if (room.phase === 'bridges' && room.demo) {
      const request = room.bridges.pending.find(({ replyAt }) => replyAt <= now);
      if (request) {
        const updated = { ...room, bridges: confirmBridge(room.bridges, request, demoReplyIdea(request)) };
        return saveRoom(updated, { type: 'bridge-confirmed', pair: request.id, actor: room.bridges.roster[request.b],
          target: room.bridges.roster[request.a], idea: demoReplyIdea(request) });
      }
    }
    if (room.phase === 'spread' && now >= room.spread.deadline) {
      const completed = { ...room, phase: 'spread-result', spread: { ...room.spread, ended: 'time' } };
      return saveRoom(completed, { type: 'contagion-expired', deadline: new Date(room.spread.deadline).toISOString() });
    }
    return room;
  }

  function isOnline(room, id, now) {
    return room.demo || now - (presence.get(id) ?? 0) < aliveFor;
  }

  function markPresent(room, id) {
    if (!room.demo) presence.set(id, Date.now());
  }

  function previewsFor(room) {
    if (!previewCache.has(room)) {
      previewCache.set(room, networkPreviews(Object.values(room.networkProfiles)));
    }
    return previewCache.get(room);
  }

  function publicState(room, { forHost = false } = {}) {
    const players = Object.values(room.players);
    const now = Date.now();
    const counts = Object.fromEntries(readyCheck.options.map(({ id }) => [id, 0]));
    for (const answer of Object.values(room.answers)) counts[answer]++;
    const collecting = room.phase === 'network-setup';
    const profilePhase = collecting || room.phase === 'network';
    const estimating = ['estimate', 'estimate-result', 'estimate-summary'].includes(room.phase);
    const quiz = estimating ? room.estimation : null;
    const canDisplayGraph = graphDisplayPhases.has(room.phase);
    const networkVisible = canDisplayGraph && room.networkVisible === true;
    const includeNetwork = networkVisible || (forHost && (canDisplayGraph || room.phase === 'estimate-summary'));
    const buildingBridges = ['bridges', 'bridges-result'].includes(room.phase);
    const bridges = buildingBridges ? room.bridges : null;
    if (bridges && !bridgeCache.has(bridges)) bridgeCache.set(bridges, bridgeSummary(bridges));
    return {
      code: room.code,
      ...(room.demo ? { demo: true } : {}),
      rulesVisible: room.rulesVisible !== false,
      phase: room.phase,
      round: room.round,
      joined: players.length,
      online: players.filter(({ id }) => isOnline(room, id, now)).length,
      submitted: Object.keys(quiz?.votes ?? (profilePhase ? room.networkProfiles ?? {} : room.answers)).length,
      activity: ['round', 'results'].includes(room.phase) ? readyCheck : null,
      ...(collecting ? { questions: networkQuestions } : {}),
      ...(room.phase === 'network' ? { profileSummary: summarizeProfiles(Object.values(room.networkProfiles ?? {})) } : {}),
      ...(canDisplayGraph ? { networkVisible, networkSource: room.network.source } : {}),
      ...(includeNetwork ? { network: {
        source: room.network.source, nodeCount: room.network.nodeCount, edges: room.network.edges,
      } } : {}),
      results: room.phase === 'results' ? counts : null,
      ...(room.spread ? { spread: spreadState(room.spread, now) } : {}),
      ...(bridges ? { bridges: {
        ...bridgeCache.get(bridges),
        source: bridges.source,
        crossTopics: bridges.crossTopics,
        number: bridges.number ?? 1,
        count: bridges.links.length,
        seconds: Math.max(0, Math.ceil((bridges.deadline - now) / 1000)),
        ideas: bridges.showIdeas ? bridges.links.flatMap(bridgeIdeas) : null,
      } } : {}),
      ...(quiz ? { estimation: {
        number: quiz.index + 1,
        total: estimateQuestions.length,
        question: estimateQuestions[quiz.index],
        focus: networkVisible && estimateQuestions[quiz.index].fields[0].id === 'diameter' ? quiz.exact.component : [],
        reveal: room.phase === 'estimate-result' ? quiz.results[quiz.index] : null,
        summary: room.phase === 'estimate-summary' ? quiz.results : null,
      } } : {}),
    };
  }

  function playerId(req, room) {
    return demos.get(room.code)?.playerId ?? cookie(req, 'quiz_player_' + room.code);
  }

  function identity(req, res, room, secure) {
    const name = 'quiz_player_' + room.code;
    const existing = playerId(req, room);
    if (/^[a-f0-9]{40}$/.test(existing ?? '')) return existing;
    const id = randomBytes(20).toString('hex');
    setCookie(res, name, id, secure);
    return id;
  }

  function requireDemo(req, demo) {
    if (demo.expiresAt <= Date.now() || !sameSecret(cookie(req, 'quiz_demo'), demo.token)) {
      fail(404, 'This demo is available in the browser that started it, for up to two hours.');
    }
  }

  function requireHost(req, code) {
    const demo = demos.get(code);
    if (demo) return requireDemo(req, demo);
    if (!sameSecret(cookie(req, 'quiz_host'), hostSession)) fail(401, 'Enter the host key to continue.');
  }

  async function handle(req, res) {
    const scheme = req.socket.encrypted || req.headers['x-forwarded-proto']?.split(',')[0].trim() === 'https' ? 'https' : 'http';
    const origin = originOverride ?? new URL(scheme + '://' + req.headers.host).origin;
    const secure = origin.startsWith('https:');
    const url = new URL(req.url, 'http://quiz.local');
    const method = req.method;
    const path = url.pathname;
    const code = (url.searchParams.get('room') ?? '').toUpperCase();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");

    if (method === 'GET' && pages.has(path)) {
      return reply(res, 200, page.replace('VIEW_NAME', pages.get(path)), 'text/html; charset=utf-8');
    }
    if (method === 'GET' && assetContents.has(path)) {
      const [contents, type] = assetContents.get(path);
      return reply(res, 200, contents, type);
    }
    if (method === 'GET' && path === '/health') return reply(res, 200, { ok: true });

    if (method === 'POST' && req.headers.origin && req.headers.origin !== origin) {
      fail(403, 'Open the quiz directly to continue.');
    }
    if (method === 'POST' && path === '/api/demo') {
      await bodyOf(req);
      const now = Date.now();
      const previous = cookie(req, 'quiz_demo');
      for (const [code, demo] of demos) {
        if (demo.expiresAt <= now || sameSecret(previous, demo.token)) demos.delete(code);
      }
      if (demos.size >= demoLimit) fail(503, 'All demo rooms are in use. Try again later.');
      const room = { ...newRoom(), demo: true, players: demoPlayers() };
      const token = randomBytes(24).toString('hex');
      demos.set(room.code, { room, token, playerId: randomBytes(20).toString('hex'), expiresAt: now + demoLifetime });
      saveRoom(room, { type: 'demo-started' });
      setCookie(res, 'quiz_demo', token, secure);
      return reply(res, 201, { code: room.code });
    }
    if (method === 'POST' && path === '/api/host/login') {
      const { key } = await bodyOf(req);
      if (typeof key !== 'string' || !sameSecret(key, hostKey)) fail(401, 'Incorrect host key.');
      setCookie(res, 'quiz_host', hostSession, secure);
      return reply(res, 200, { ok: true });
    }
    if (path === '/api/host/rooms') {
      requireHost(req);
      if (method === 'GET') return reply(res, 200, { rooms: Object.keys(rooms).reverse() });
      if (method === 'POST') {
        const room = newRoom();
        saveRoom(room);
        return reply(res, 201, { code: room.code });
      }
    }

    if (method === 'POST' && path === '/api/host/rules') {
      const { visible } = await bodyOf(req);
      requireHost(req, code);
      const room = getRoom(req, code);
      if (typeof visible !== 'boolean') fail(400, 'Choose whether to show the rules.');
      saveRoom({ ...room, rulesVisible: visible }, { type: 'rules-visibility', visible });
      return reply(res, 200, { ok: true });
    }

    if (method === 'GET' && path === '/api/host/state') {
      requireHost(req, code);
      const room = getRoom(req, code);
      const now = Date.now();
      const participants = Object.values(room.players).map(({ id, name }) => ({ name, online: isOnline(room, id, now) }));
      const setup = room.phase === 'network-setup' ? {
        revision: room.networkRevision,
        previews: previewsFor(room),
      } : {};
      const bridgeSetup = room.phase === 'bridges' || room.phase === 'bridges-result' ? {
        bridgeIdeas: namedBridgeIdeas(room),
        pendingBridges: room.bridges.pending.length,
      } : {};
      if (room.phase === 'bridges-result') {
        bridgeSetup.spreadSetup = {
          defaultMinutes: spreadDurationMs / 60_000,
          components: bridgeComponents(room.bridges).map((component) => component.map((index) => {
            const id = room.bridges.roster[index];
            return { index, name: room.players[id].name, online: isOnline(room, id, now) };
          })),
        };
      }
      return reply(res, 200, { ...publicState(room, { forHost: true }), participants, ...setup, ...bridgeSetup });
    }
    if (method === 'GET' && path === '/api/state') {
      const room = getRoom(req, code);
      return reply(res, 200, publicState(room));
    }
    if (method === 'GET' && path === '/api/qr') {
      getRoom(req, code);
      const target = new URL('/play?room=' + code, origin);
      const image = await QRCode.toString(target.href, { type: 'svg', margin: 4, errorCorrectionLevel: 'M' });
      return reply(res, 200, image, 'image/svg+xml');
    }
    if (method === 'GET' && path === '/api/player') {
      const room = getRoom(req, code);
      const id = identity(req, res, room, secure);
      const player = room.players[id];
      if (player) markPresent(room, id);
      const bridgeGame = ['bridges', 'bridges-result'].includes(room.phase) ? room.bridges : null;
      return reply(res, 200, {
        ...publicState(room),
        player: player ? { name: player.name, nameNeedsChange: nameOwner(room.players, player.name)?.id !== id } : null,
        answer: room.answers[id] ?? null,
        profile: room.networkProfiles?.[id] ?? null,
        estimate: ['estimate', 'estimate-result'].includes(room.phase) ? room.estimation.votes[id] ?? null : null,
        spreadPlayer: room.spread ? spreadPlayer(room.spread, id, room.players, Date.now(), room.demo) : null,
        bridgePlayer: bridgeGame ? bridgePlayerState(bridgeGame, id, room.players, room.phase === 'bridges') : null,
        ...(room.demo && room.phase === 'bridges' ? { demoPartners: demoBridgeTargets(bridgeGame, room.players, bridgeGame.roster.indexOf(id))
          .map((index) => room.players[bridgeGame.roster[index]].name) } : {}),
      });
    }
    if (method === 'POST' && path === '/api/join') {
      const { nickname } = await bodyOf(req);
      const room = getRoom(req, code);
      const id = identity(req, res, room, secure);
      const name = typeof nickname === 'string' ? nickname.trim() : '';
      const current = room.players[id];
      if (!current || nameOwner(room.players, current.name)?.id !== id) {
        if (name.length < 1 || name.length > 30 || /[\x00-\x1f\x7f]/.test(name)) {
          fail(400, 'Enter a name of 1–30 characters.');
        }
        if (nameOwner(room.players, name)) {
          fail(409, 'That name is already taken. Try the name you go by plus your surname or an initial.');
        }
        if (!current && Object.keys(room.players).length >= spreadCodeCount) {
          fail(409, 'This room is full. It can hold up to ' + spreadCodeCount + ' participants.');
        }
        saveRoom({ ...room, players: { ...room.players, [id]: { id, name } } },
          { type: current ? 'name-changed' : 'player-joined', actor: id, name });
      }
      markPresent(room, id);
      return reply(res, 200, { ok: true });
    }
    if (method === 'POST' && path === '/api/profile') {
      const { round, profile } = await bodyOf(req);
      const room = getRoom(req, code);
      const id = playerId(req, room);
      if (!/^[a-f0-9]{40}$/.test(id ?? '') || !room.players[id]) fail(401, 'Join the room before answering.');
      if (room.phase !== 'network-setup' || room.round !== round) fail(409, 'The network setup has closed.');
      if (!validProfile(profile)) fail(400, 'Choose one option for each question.');
      const previous = room.networkProfiles[id];
      if (!previous || networkQuestions.some(({ id: question }) => previous[question] !== profile[question])) {
        saveRoom({
          ...room,
          networkProfiles: { ...room.networkProfiles, [id]: profile },
          networkRevision: room.networkRevision + 1,
        }, { type: 'research-profile', actor: id, profile });
      }
      markPresent(room, id);
      return reply(res, 200, { ok: true });
    }
    if (method === 'POST' && path === '/api/host/network') {
      const { action, round, revision, choice } = await bodyOf(req);
      requireHost(req, code);
      const room = getRoom(req, code);
      if (room.round !== round) fail(409, 'The room has moved on. Try again.');
      if (action === 'open' && room.phase === 'lobby') {
        const profiles = room.demo ? demoProfiles(room.players) : {};
        saveRoom({
          ...room, phase: 'network-setup', round: round + 1,
          networkProfiles: profiles, networkRevision: Object.keys(profiles).length,
        });
      } else if (action === 'publish' && room.phase === 'network-setup') {
        if (room.networkRevision !== revision) fail(409, 'New answers arrived. Review the updated previews and try again.');
        const previews = previewsFor(room);
        const selected = typeof choice === 'string' && Object.hasOwn(previews, choice) ? previews[choice] : null;
        if (!selected || (choice !== 'fallback' && selected.graph.nodeCount < 2)) {
          fail(400, 'Choose the backup graph or wait for at least two responses.');
        }
        const graph = {
          ...selected.graph,
          source: choice,
          nodePlayers: choice === 'fallback' ? [] : Object.keys(room.networkProfiles),
        };
        saveRoom({
          ...room,
          phase: 'network',
          networkVisible: false,
          network: graph,
        }, { type: 'network-selected', choice, graph });
      } else if (action === 'reopen' && room.phase === 'network') {
        const { network, estimation, networkVisible, ...setup } = room;
        saveRoom({ ...setup, phase: 'network-setup', round: round + 1 });
      } else if (graphDisplayPhases.has(room.phase) && (action === 'show' || action === 'hide')) {
        saveRoom({ ...room, networkVisible: action === 'show' }, { type: 'network-visibility', visible: action === 'show' });
      } else {
        fail(409, 'The room has moved on. Try again.');
      }
      return reply(res, 200, { ok: true });
    }
    if (method === 'GET' && path === '/api/host/game-export') {
      requireHost(req, code);
      const room = getRoom(req, code);
      res.setHeader('Content-Disposition', 'attachment; filename="complexity-quiz-' + code + '.json"');
      return reply(res, 200, exportGame(room, Date.now()));
    }
    if (method === 'GET' && path === '/api/host/bridge-ideas') {
      requireHost(req, code);
      const room = getRoom(req, code);
      if (!['bridges-result', 'spread', 'spread-result'].includes(room.phase)) {
        fail(409, 'Finish the bridge game before exporting ideas.');
      }
      const ideas = namedBridgeIdeas(room);
      res.setHeader('Content-Disposition', 'attachment; filename="bridge-ideas-' + code + '.json"');
      return reply(res, 200, { room: code, ideas });
    }
    if (method === 'POST' && path === '/api/host/bridges') {
      const { action, round, from, to } = await bodyOf(req);
      requireHost(req, code);
      const room = getRoom(req, code);
      if (room.round !== round) fail(409, 'The room has moved on. Try again.');
      if (action === 'start' && ['network', 'estimate-summary'].includes(room.phase)) {
        if (Object.keys(room.players).length < 2) fail(400, 'Wait for at least two people to join the room.');
        const game = startBridges(room, Date.now());
        const bridges = room.demo ? seedDemoBridges(game, room.players) : game;
        saveRoom({ ...room, phase: 'bridges', round: round + 1, bridges },
          { type: 'bridge-round-opened', bridgeRound: bridges.number, simulatedLinks: bridges.links });
      } else if (action === 'finish' && room.phase === 'bridges') {
        saveRoom({ ...room, phase: 'bridges-result', bridges: { ...room.bridges, pending: [] } },
          { type: 'bridge-round-closed', reason: 'host', bridgeRound: room.bridges.number ?? 1, metrics: bridgeSummary(room.bridges) });
      } else if (action === 'next-round' && room.phase === 'bridges-result' && (room.bridges.number ?? 1) === 1) {
        const game = startSecondBridgeRound(room.bridges, Date.now());
        const bridges = room.demo ? seedDemoBridges(game, room.players) : game;
        saveRoom({ ...room, phase: 'bridges', round: round + 1, bridges },
          { type: 'bridge-round-opened', bridgeRound: bridges.number, simulatedLinks: bridges.links.slice(bridges.roundStart) });
      } else if (action === 'add-link' && room.phase === 'bridges-result') {
        const game = room.bridges;
        const components = bridgeComponents(game);
        const first = components.findIndex((component) => component.includes(from));
        const second = components.findIndex((component) => component.includes(to));
        if (first < 0 || second < 0 || first === second) {
          fail(409, 'Choose two participants from different connected components.');
        }
        const bridges = { ...game, hostLinks: [...(game.hostLinks ?? []), [from, to]] };
        saveRoom({ ...room, bridges }, { type: 'bridge-host-link', actor: game.roster[from], target: game.roster[to],
          bridgeRound: game.number, metrics: bridgeSummary(bridges) });
      } else if (['show', 'hide'].includes(action) && room.phase === 'bridges-result') {
        saveRoom({ ...room, bridges: { ...room.bridges, showIdeas: action === 'show' } },
          { type: 'bridge-ideas-visibility', visible: action === 'show' });
      } else {
        fail(409, 'The room has moved on. Try again.');
      }
      return reply(res, 200, { ok: true });
    }
    if (method === 'POST' && path === '/api/bridge') {
      const { action, round, partner, idea, proposal } = await bodyOf(req);
      const room = getRoom(req, code);
      const id = playerId(req, room);
      if (!/^[a-f0-9]{40}$/.test(id ?? '') || !room.players[id]) fail(401, 'Join the room before building a bridge.');
      if (room.phase !== 'bridges' || room.round !== round) fail(409, 'The bridge game has closed.');
      const game = room.bridges;
      const index = game.roster.indexOf(id);
      if (index < 0) fail(409, 'You joined after the bridge game started.');
      const existing = pendingBridge(game, index);

      if (action === 'cancel') {
        if (!existing || existing.id !== proposal) fail(409, 'This proposal is no longer available.');
        const pending = game.pending.filter(({ id }) => id !== existing.id);
        saveRoom({ ...room, bridges: { ...game, pending } }, { type: 'bridge-cancelled', actor: id, pair: existing.id });
      } else if (action === 'propose' || action === 'confirm') {
        if (action === 'confirm' && (!existing || existing.id !== proposal || existing.b !== index)) {
          fail(409, 'This proposal is no longer available.');
        }
        if (nameOwner(room.players, room.players[id].name)?.id !== id) {
          fail(409, 'Choose a unique name before building a bridge.');
        }
        const sentence = normalizeIdea(idea);
        if (!sentence) fail(400, 'Write one sentence of up to ' + ideaLimit + ' characters.');
        const key = nameKey(partner);
        const matches = game.roster.filter((id) => nameKey(room.players[id].name) === key);
        if (matches.length > 1) fail(409, 'More than one participant has that name. Ask them to choose a unique name.');
        const target = game.roster.indexOf(matches[0]);
        if (existing?.b === index && existing.a === target) {
          saveRoom({ ...room, bridges: confirmBridge(game, existing, sentence) },
            { type: 'bridge-confirmed', actor: id, target: game.roster[target], pair: existing.id, idea: sentence });
        } else {
          if (action === 'confirm') fail(409, 'Enter the name of the person who sent this request.');
          const problem = bridgeEligibility(game, index, target);
          if (problem) fail(409, problem);
          const pair = { id: randomBytes(10).toString('hex'), a: index, b: target, idea: sentence };
          if (room.players[game.roster[target]].simulated) pair.replyAt = Date.now() + 1200;
          const pending = [...game.pending, pair];
          saveRoom({ ...room, bridges: { ...game, pending } },
            { type: 'bridge-proposed', actor: id, target: game.roster[target], pair: pair.id, idea: sentence });
        }
      } else {
        fail(400, 'Choose a bridge action.');
      }
      markPresent(room, id);
      return reply(res, 200, { ok: true });
    }
    if (method === 'POST' && path === '/api/host/spread') {
      const { action, round, blueSeed, redSeed, minutes } = await bodyOf(req);
      requireHost(req, code);
      const room = getRoom(req, code);
      if (room.round !== round) fail(409, 'The room has moved on. Try again.');
      if (action === 'start' && room.phase === 'bridges-result') {
        if (room.bridges.roster.length > spreadCodeCount) {
          fail(409, 'The idea game supports up to ' + spreadCodeCount + ' players with two-digit codes.');
        }
        const now = Date.now();
        const online = new Set(room.bridges.roster.filter((id) => isOnline(room, id, now)));
        const deadline = minutes === undefined ? now + spreadDurationMs : spreadDeadline(now, minutes);
        const game = startSpread(room.bridges, online, now, {
          preferredId: demos.get(code)?.playerId, blueSeed, redSeed, duration: deadline - now,
        });
        if (!game) fail(409, 'Choose two different online players in the same connected component, or use Random.');
        saveRoom({ ...room, phase: 'spread', round: round + 1, spread: game },
          { type: 'contagion-started', durationMinutes: (deadline - now) / 60_000, deadline: new Date(deadline).toISOString() });
      } else if (action === 'extend' && room.phase === 'spread') {
        const deadline = spreadDeadline(room.spread.deadline, minutes);
        saveRoom({ ...room, spread: { ...room.spread, deadline } },
          { type: 'contagion-extended', addedMinutes: minutes, deadline: new Date(deadline).toISOString() });
      } else if (action === 'finish' && room.phase === 'spread') {
        saveRoom({ ...room, phase: 'spread-result', spread: { ...room.spread, ended: 'host' } });
      } else if (action === 'simulate' && room.demo && room.phase === 'spread') {
        const updated = simulateEncounter(room.spread, room.players, Date.now());
        if (!updated) fail(409, 'No simulated encounters are available right now. Check cooldowns or end the round.');
        saveRoom({ ...room, spread: updated, phase: updated.ended ? 'spread-result' : 'spread' });
      } else {
        fail(409, 'The room has moved on. Try again.');
      }
      return reply(res, 200, { ok: true });
    }
    if (method === 'POST' && path === '/api/spread') {
      const { round, partner } = await bodyOf(req);
      const room = getRoom(req, code);
      const id = playerId(req, room);
      if (!/^[a-f0-9]{40}$/.test(id ?? '') || !room.players[id]) fail(401, 'Join the room before playing.');
      if (room.phase !== 'spread' || room.round !== round) fail(409, 'The idea game has ended.');
      const game = room.spread;
      const a = game.roster.indexOf(id);
      if (a < 0) fail(409, 'You joined after the roster was frozen.');
      const b = typeof partner === 'string' ? game.codes.indexOf(partner.trim()) : -1;
      const now = Date.now();
      if (now >= game.deadline) fail(409, 'The idea game has ended.');
      const problem = encounterProblem(game, a, b, now);
      if (problem) fail(409, problem);
      const updated = spreadEncounter(game, a, b, now);
      saveRoom({ ...room, spread: updated, phase: updated.ended ? 'spread-result' : 'spread' });
      markPresent(room, id);
      return reply(res, 200, { ok: true });
    }
    if (method === 'POST' && path === '/api/estimate') {
      const { round, values } = await bodyOf(req);
      const room = getRoom(req, code);
      const id = playerId(req, room);
      if (!/^[a-f0-9]{40}$/.test(id ?? '') || !room.players[id]) fail(401, 'Join the room before answering.');
      if (room.phase !== 'estimate' || room.round !== round) fail(409, 'This question has closed.');
      const quiz = room.estimation;
      const error = estimateError(estimateQuestions[quiz.index], values);
      if (error) fail(400, error);
      saveRoom({ ...room, estimation: { ...quiz, votes: { ...quiz.votes, [id]: values } } },
        { type: 'estimate-submitted', actor: id, question: quiz.index + 1, values });
      markPresent(room, id);
      return reply(res, 200, { ok: true });
    }
    if (method === 'POST' && path === '/api/host/estimation') {
      const { action, round } = await bodyOf(req);
      requireHost(req, code);
      const room = getRoom(req, code);
      if (room.round !== round) fail(409, 'The room has moved on. Try again.');
      const quiz = room.estimation;
      if (action === 'start' && room.phase === 'network') {
        const exact = measureNetwork(room.network);
        const votes = room.demo ? demoVotes(room.players, estimateQuestions[0].fields, exact) : {};
        saveRoom({
          ...room,
          phase: 'estimate',
          networkVisible: false,
          round: round + 1,
          estimation: { index: 0, exact, votes, results: [] },
        });
      } else if (action === 'reveal' && room.phase === 'estimate') {
        const result = revealEstimates(estimateQuestions[quiz.index], quiz.votes, quiz.exact);
        saveRoom({ ...room, phase: 'estimate-result', estimation: { ...quiz, results: [...quiz.results, result] } },
          { type: 'estimate-revealed', question: quiz.index + 1, votes: quiz.votes, result });
      } else if (action === 'next' && room.phase === 'estimate-result') {
        const index = quiz.index + 1;
        if (index === estimateQuestions.length) saveRoom({ ...room, phase: 'estimate-summary' });
        else {
          const votes = room.demo ? demoVotes(room.players, estimateQuestions[index].fields, quiz.exact) : {};
          saveRoom({
            ...room, phase: 'estimate', round: round + 1, networkVisible: false,
            estimation: { ...quiz, index, votes },
          });
        }
      } else if (action === 'back' && room.phase === 'estimate-summary') {
        saveRoom({ ...room, phase: 'network', networkVisible: false });
      } else {
        fail(409, 'The room has moved on. Try again.');
      }
      return reply(res, 200, { ok: true });
    }
    if (method === 'POST' && path === '/api/answer') {
      const { option, round } = await bodyOf(req);
      const room = getRoom(req, code);
      const id = playerId(req, room);
      if (!/^[a-f0-9]{40}$/.test(id ?? '') || !room.players[id]) fail(401, 'Join the room before answering.');
      if (room.phase !== 'round' || room.round !== round) fail(409, 'This round has ended.');
      if (!readyCheck.options.some(({ id: value }) => value === option)) fail(400, 'Choose one of the options.');
      saveRoom({ ...room, answers: { ...room.answers, [id]: option } }, { type: 'ready-check-answer', actor: id, option });
      markPresent(room, id);
      return reply(res, 200, { ok: true });
    }
    if (method === 'POST' && path === '/api/host/phase') {
      const { action, round } = await bodyOf(req);
      requireHost(req, code);
      const room = getRoom(req, code);
      if (room.round !== round) fail(409, 'The room has moved on. Try again.');
      const transitions = { lobby: 'start', round: 'reveal', results: 'lobby' };
      if (transitions[room.phase] !== action) fail(409, 'The room has moved on. Try again.');
      if (action === 'start') {
        const bots = room.demo ? Object.values(room.players).filter(({ simulated }) => simulated) : [];
        const answers = Object.fromEntries(bots.map(({ id }) => [id, 'ready']));
        saveRoom({ ...room, phase: 'round', round: room.round + 1, answers });
      }
      if (action === 'reveal') saveRoom({ ...room, phase: 'results' }, { type: 'ready-check-revealed', votes: room.answers });
      if (action === 'lobby') saveRoom({ ...room, phase: 'lobby', answers: {} });
      return reply(res, 200, { ok: true });
    }
    fail(404, 'Page not found.');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (!error.status) console.error(error);
      if (!res.headersSent) reply(res, error.status ?? 500, { error: error.status ? error.message : 'Something went wrong.' });
    });
  });
  return { server, hostKey };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const { server, hostKey } = createQuizServer();
  const port = Number(process.env.PORT ?? 3000);
  server.listen(port, '0.0.0.0', () => {
    console.log('Host: http://localhost:' + port + '/host');
    if (!process.env.QUIZ_HOST_KEY) console.log('Host key: ' + hostKey);
    for (const address of Object.values(networkInterfaces()).flat()) {
      if (address.family === 'IPv4' && !address.internal) {
        console.log('Same-network host and QR: http://' + address.address + ':' + port + '/host');
      }
    }
  });
}
