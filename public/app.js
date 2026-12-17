import { networkDiagram } from './graph.js';
import { estimateChart, formatEstimate, formatExact, formatGap } from './estimate.js';

const app = document.querySelector('#app');
const connection = document.querySelector('#connection');
const view = document.body.dataset.view;
const room = (new URLSearchParams(location.search).get('room') || '').toUpperCase();
const roomQuery = '?room=' + encodeURIComponent(room);
const playerPage = '/play' + roomQuery;
const screenPage = '/screen' + roomQuery;
const roomCode = /^[A-Z2-9]{6}$/;
let current;
let renderKey = '';
let pollTimer;
let polling = false;
let reconnectDelay = 1500;
let bridgeDraft;
let estimateDraft;
let spreadDraft = '';
const hostDraft = new Map();
let lastAnimatedEncounter;
let encounterOverlay;

function element(tag, label, props = {}) {
  const node = document.createElement(tag);
  node.textContent = label;
  Object.assign(node, props);
  return node;
}

function section(title, text) {
  const panel = element('section', '', { className: 'panel' });
  panel.append(element('h1', title));
  if (text) panel.append(element('p', text, { className: 'lede' }));
  return panel;
}

async function api(path, body) {
  const params = body === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
  const response = await fetch('/api/' + path, { ...params, signal: AbortSignal.timeout(6000) });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status });
  return result;
}

function form(panel, label, options, buttonText, submit) {
  const wrapper = element('form', '');
  const field = element('input', '', { id: 'entry', required: true, ...options });
  const button = element('button', buttonText);
  const error = element('p', '', { className: 'feedback', role: 'status' });
  wrapper.append(element('label', label, { htmlFor: field.id }), field, button, error);
  wrapper.addEventListener('submit', async (event) => {
    event.preventDefault();
    button.disabled = true;
    error.textContent = '';
    try {
      await submit(field.value);
    } catch (problem) {
      error.textContent = problem.message;
    } finally {
      button.disabled = false;
    }
  });
  panel.append(wrapper);
}

function action(parent, label, callback, minor = false) {
  const button = element('button', label, { className: minor ? 'secondary' : '' });
  button.addEventListener('click', async () => {
    button.disabled = true;
    const feedback = parent.querySelector('.feedback');
    if (feedback) feedback.textContent = '';
    try {
      await callback();
    } catch (error) {
      if (feedback) feedback.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
  parent.append(button);
}

function link(label, href) {
  return element('a', label, { href, className: 'text-link' });
}

function addDemoStart(panel) {
  const controls = element('div', '', { className: 'controls' });
  action(controls, 'Start demo', async () => {
    const { code } = await api('demo', {});
    location.href = '/host?room=' + code;
  });
  controls.append(element('p', '', { className: 'feedback', role: 'status' }));
  panel.append(controls);
}

function demoNavigation() {
  const navigation = element('nav', '', { className: 'demo-nav', ariaLabel: 'Demo views' });
  navigation.append(element('strong', 'Solo demo'));
  for (const [mode, label, href] of [
    ['host', 'Host controls', '/host' + roomQuery],
    ['play', 'Player view', playerPage],
    ['screen', 'Projector view', screenPage],
  ]) {
    if (mode === view) continue;
    navigation.append(element('a', label, { href, target: '_blank', rel: 'noopener', className: 'text-link' }));
  }
  return navigation;
}

function roomEntry() {
  const panel = section('Complexity Quiz', 'Join a live room from your phone.');
  form(panel, 'Room code', {
    maxLength: 6, pattern: '[A-Za-z2-9]{6}', autoCapitalize: 'characters', spellcheck: false, autocomplete: 'off',
  }, 'Find room', (code) => {
    location.href = '/play?room=' + encodeURIComponent(code.toUpperCase());
  });
  app.replaceChildren(panel);
}

function tag(label) {
  return element('p', label, { className: 'room-tag' });
}

function counts() {
  const row = element('div', '', { className: 'counts' });
  for (const [name, title] of [['joined', 'Joined'], ['online', 'Online'], ['submitted', 'Responses']]) {
    const item = element('div', '');
    item.append(element('strong', '0', { id: name }), element('span', title));
    row.append(item);
  }
  return row;
}

function refreshCounts(state) {
  for (const field of ['joined', 'online', 'submitted']) {
    const cell = document.getElementById(field);
    if (cell) cell.textContent = state[field];
  }
}

function renderProfile(state) {
  const panel = section('Build the network',
    'For each question, choose the one option closest to what you actually study, the methods you use, or what you work with.');
  const wrapper = element('form', '', { className: 'profile-form' });
  for (const question of state.questions) {
    const field = element('select', '', { id: question.id, name: question.id, required: true });
    field.append(element('option', 'Select one', { value: '', disabled: true }));
    for (const option of question.options) {
      field.append(element('option', option.label, { value: option.id }));
    }
    field.value = state.profile?.[question.id] ?? '';
    wrapper.append(element('label', question.label, { htmlFor: field.id }), field);
  }
  const button = element('button', state.profile ? 'Update answers' : 'Submit answers');
  const message = 'Answers saved. You can update them until the network is ready.';
  const status = element('p', state.profile ? message : '', { className: 'feedback', role: 'status' });
  wrapper.append(button, status);
  wrapper.addEventListener('submit', async (event) => {
    event.preventDefault();
    button.disabled = true;
    try {
      await api('profile' + roomQuery, {
        round: state.round,
        profile: Object.fromEntries(new FormData(wrapper)),
      });
      status.textContent = message;
      button.textContent = 'Update answers';
      await poll();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
  panel.append(wrapper, tag('Room ' + room), counts());
  return panel;
}

function renderEstimateVote(state) {
  const { question, number, total } = state.estimation;
  const panel = section(question.title, question.prompt);
  const wrapper = element('form', '', { className: 'profile-form' });
  for (const field of question.fields) {
    const input = element('input', '', {
      id: field.id, name: field.id, type: 'text', required: true,
      inputMode: field.decimal ? 'decimal' : 'numeric', autocomplete: 'off', maxLength: 16,
      value: (estimateDraft?.round === state.round ? estimateDraft.fields[field.id] : undefined)
        ?? state.estimate?.[field.id] ?? '',
    });
    wrapper.append(element('label', field.label, { htmlFor: input.id }), input);
  }
  const button = element('button', state.estimate ? 'Update estimate' : 'Submit estimate');
  const message = 'Estimate saved. You can update it until the host reveals the result.';
  const status = element('p', state.estimate ? message : '', { className: 'feedback', role: 'status' });
  wrapper.append(button, status);
  wrapper.addEventListener('input', () => {
    estimateDraft = { round: state.round, fields: Object.fromEntries(new FormData(wrapper)) };
  });
  wrapper.addEventListener('submit', async (event) => {
    event.preventDefault();
    const values = {};
    for (const [id, entry] of new FormData(wrapper)) {
      const typed = entry.trim().replace(',', '.');
      if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(typed)) {
        status.textContent = 'Enter a number in every field.';
        return;
      }
      values[id] = Number(typed);
    }
    button.disabled = true;
    try {
      await api('estimate' + roomQuery, { round: state.round, values });
      estimateDraft = undefined;
      status.textContent = message;
      button.textContent = 'Update estimate';
      await poll();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
  panel.prepend(tag('Question ' + number + ' / ' + total));
  const tally = element('p', '', { className: 'estimate-tally' });
  tally.append(element('strong', '', { id: 'submitted' }), element('span', ' estimates submitted'));
  panel.append(wrapper, tally);
  if (state.network) panel.append(networkChart(state.network, state.estimation.focus));
  return panel;
}

function renderBridgePlayer(state) {
  const active = state.phase === 'bridges';
  const player = state.bridgePlayer;
  if (!player) return bridgeScreen(state);
  const pair = player.pair;
  const secondRound = state.bridges.number === 2;
  const panel = active
    ? section(secondRound ? 'Build the Bridges · Round 2' : 'Build the Bridges',
      'Meet someone new. Each of you enters the name the other person joined with and writes a short research idea.')
    : bridgeScreen(state);
  if (active) {
    panel.append(tag('Your name · ' + state.player.name), element('p', '', { id: 'bridge-clock', className: 'bridge-clock' }));
  }
  if (pair) {
    const details = element('section', '', { className: 'bridge-pair' });
    const heading = {
      accepted: 'Bridge confirmed with ',
      incoming: 'Bridge request from ',
      outgoing: 'Bridge request to ',
    }[pair.state];
    details.append(element('h2', heading + pair.partner));
    for (const idea of pair.ideas) details.append(element('p', idea, { className: 'bridge-idea' }));
    if (pair.state === 'accepted') {
      details.append(element('p', 'Your research ideas have been saved.'));
    } else {
      const controls = element('div', '', { className: 'controls' });
      if (pair.state === 'outgoing') {
        details.append(element('p', 'Waiting for ' + pair.partner + ' to enter your name and their idea.'));
      }
      action(controls, pair.state === 'incoming' ? 'Decline' : 'Cancel request', async () => {
        await api('bridge' + roomQuery, { action: 'cancel', round: state.round, proposal: pair.id });
        bridgeDraft = undefined;
        await poll();
      }, true);
      controls.append(element('p', '', { className: 'feedback', role: 'status' }));
      details.append(controls);
    }
    panel.append(details);
  }
  const incoming = pair?.state === 'incoming';
  if (active && (!pair || incoming)) {
    const wrapper = element('form', '', { className: 'profile-form' });
    const draft = bridgeDraft?.round === state.round ? bridgeDraft : {};
    const name = element('input', '', {
      id: 'bridge-name', required: true, maxLength: 30, autocomplete: 'off', value: draft.partner ?? '',
    });
    const idea = element('textarea', '', {
      id: 'bridge-idea', required: true, maxLength: 160, rows: 3, value: draft.idea ?? '',
    });
    const button = element('button', incoming ? 'Confirm bridge' : 'Send bridge request');
    const status = element('p', '', { className: 'feedback', role: 'status' });
    if (!incoming && state.bridges.crossTopics) {
      wrapper.append(element('p', 'Choose someone with a different research topic.'));
    }
    if (!incoming && !secondRound && state.demoPartners?.length) {
      wrapper.append(element('p', 'Available demo partners · ' + state.demoPartners.join(', ')));
    }
    wrapper.append(
      element('label', 'Other participant’s name', { htmlFor: name.id }), name,
      element('label', 'What could you investigate together?', { htmlFor: idea.id }), idea,
      element('small', 'One sentence, up to 160 characters. You can both enter the same idea.'),
      button, status,
    );
    wrapper.addEventListener('input', () => {
      bridgeDraft = { round: state.round, partner: name.value, idea: idea.value };
    });
    wrapper.addEventListener('submit', async (event) => {
      event.preventDefault();
      button.disabled = true;
      status.textContent = '';
      try {
        await api('bridge' + roomQuery, {
          action: incoming ? 'confirm' : 'propose', round: state.round,
          proposal: incoming ? pair.id : undefined, partner: name.value, idea: idea.value,
        });
        bridgeDraft = undefined;
        await poll();
      } catch (error) {
        status.textContent = error.message;
      } finally {
        button.disabled = false;
      }
    });
    panel.append(wrapper);
  }
  if (player.unlinked) {
    const list = element('ul', '', { className: 'participant-list' });
    for (const { name, reason } of player.unlinked) {
      const row = element('li', '');
      if (!reason) {
        const button = element('button', name, { className: 'secondary' });
        button.addEventListener('click', () => {
          const field = panel.querySelector('#bridge-name');
          field.value = name;
          field.dispatchEvent(new Event('input', { bubbles: true }));
          panel.querySelector('#bridge-idea').focus();
        });
        row.append(button);
      } else {
        row.append(element('span', name), element('small', reason));
      }
      list.append(row);
    }
    panel.append(element('h2', 'People you aren’t linked to', { className: 'spread-neighbours-title' }),
      player.unlinked.length ? list : element('p', 'You already have a direct link to everyone.'));
  }
  if (active) {
    panel.append(element('h2', 'Room network', { className: 'spread-neighbours-title' }),
      element('p', bridgeGoal(state.bridges)), element('div', '', { id: 'player-room-overview' }));
  }
  return panel;
}

const factions = { blue: 'Pizza Model', red: 'Laplaciano', neutral: 'Neutral' };

function renderSpreadPlayer(state) {
  const active = state.phase === 'spread';
  const player = state.spreadPlayer;
  if (!player) return spreadScreen(state);
  const prompt = state.demo ? 'Enter a code from your neighbours list to play an encounter.'
    : 'Ask a neighbour for their code in person. Both of you will see the outcome.';
  const panel = active ? section('Pizza Model vs Laplaciano', prompt) : spreadScreen(state);

  panel.append(element('p', factions[player.color], { className: 'faction-label faction-' + player.color }));
  if (player.last) {
    const { last } = player;
    const percent = Math.round(100 * last.support.blue / (last.support.blue + last.support.red));
    const previous = element('section', '', { className: 'bridge-pair', role: 'status' });
    previous.append(
      element('h2', 'Encounter with ' + last.name),
      element('p', last.changed ? 'You switched to ' + factions[last.winner] + '.'
        : 'You kept your colour. Both players are now ' + factions[last.winner] + '.'),
      element('p', 'Local odds · ' + percent + '% Pizza Model · ' + (100 - percent) + '% Laplaciano'),
    );
    panel.append(previous);
  }
  if (!active) return panel;

  panel.append(tag('Your code · ' + player.code), element('p', '', { id: 'spread-timing', className: 'bridge-clock' }));
  const canPlaySomeone = player.neighbours.some((neighbour) => neighbour.color !== player.color);
  if (player.color === 'neutral') {
    panel.append(element('p', state.demo ? 'Use Simulate an encounter in Host controls to let a coloured neighbour play.'
      : 'Share your code when a coloured neighbour approaches you.'));
  } else if (canPlaySomeone) {
    form(panel, 'Neighbour’s code', {
      maxLength: player.code.length, pattern: '[0-9]{' + player.code.length + '}', inputMode: 'numeric',
      autocomplete: 'off', value: spreadDraft,
    }, 'Play encounter', async (partner) => {
      await api('spread' + roomQuery, { round: state.round, partner });
      spreadDraft = '';
      await poll();
    });
    panel.querySelector('#entry').addEventListener('input', (event) => { spreadDraft = event.target.value; });
  } else {
    panel.append(element('p', 'You have no encounters available right now.'));
  }

  panel.append(element('h2', 'Your neighbours', { className: 'spread-neighbours-title' }));
  if (player.neighbours.length) {
    const list = element('ul', '', { className: 'spread-neighbours' });
    for (const neighbour of player.neighbours) {
      const row = element('li', '');
      const name = state.demo && neighbour.code ? neighbour.name + ' · ' + neighbour.code : neighbour.name;
      const identity = element('span', '', { className: 'spread-neighbour-name' });
      const dot = element('span', '', { className: 'spread-neighbour-dot faction-' + neighbour.color });
      dot.setAttribute('aria-hidden', 'true');
      identity.append(dot, element('span', name));
      row.append(identity, element('span', factions[neighbour.color], {
        className: 'faction-' + neighbour.color,
      }));
      list.append(row);
    }
    panel.append(list);
  } else {
    panel.append(element('p', 'You have no neighbours in this network.'));
  }
  panel.append(element('h2', 'Room network', { className: 'spread-neighbours-title' }));
  panel.append(element('div', '', { id: 'player-room-overview' }));
  return panel;
}

function renderPlayer(state) {
  let panel;
  if (!state.player || state.player.nameNeedsChange) {
    const nameNeedsChange = state.player?.nameNeedsChange;
    panel = section(nameNeedsChange ? 'Choose a unique name' : 'Join the quiz', nameNeedsChange
      ? 'Someone in this room already has your name. Add your surname or an initial.'
      : 'Use the name you want other participants to call you.');
    form(panel, 'Your name', { maxLength: 30, autocomplete: 'nickname' }, nameNeedsChange ? 'Save name' : 'Join room', async (nickname) => {
      await api('join' + roomQuery, { nickname });
      await poll();
    });
  } else if (state.phase === 'lobby') {
    panel = section('You’re in, ' + state.player.name + '.', 'Leave this page open. Your next activity will appear here.');
    panel.append(tag('Room ' + room), counts());
  } else if (state.phase === 'network-setup') {
    panel = renderProfile(state);
  } else if (state.phase === 'network') {
    panel = profileScreen(state);
  } else if (state.spread) {
    panel = renderSpreadPlayer(state);
  } else if (state.bridges) {
    panel = renderBridgePlayer(state);
  } else if (state.phase === 'estimate') {
    panel = renderEstimateVote(state);
  } else if (state.phase === 'estimate-result') {
    panel = estimationScreen(state, true);
  } else if (state.phase === 'estimate-summary') {
    panel = estimationScreen(state, true);
  } else if (state.phase === 'results') {
    panel = section('Ready check results', 'Responses from the room');
    panel.append(tag('Room ' + room), counts(), readyResults(state));
  } else {
    panel = section(state.activity.title, state.activity.prompt);
    const options = element('div', '', { className: 'options' });
    for (const option of state.activity.options) {
      action(options, option.label, async () => {
        await api('answer' + roomQuery, { option: option.id, round: state.round });
        await poll();
      }, true);
      options.lastChild.dataset.option = option.id;
    }
    options.append(element('p', '', { className: 'feedback', role: 'status' }));
    panel.append(options, element('p', '', { id: 'answer-status', role: 'status' }), tag('Room ' + room), counts());
  }
  app.replaceChildren(panel);
}

function refreshAnswer(state) {
  for (const button of app.querySelectorAll('[data-option]')) {
    button.setAttribute('aria-pressed', String(button.dataset.option === state.answer));
  }
  const status = document.getElementById('answer-status');
  const label = state.activity?.options.find(({ id }) => id === state.answer)?.label;
  if (status) {
    const message = label ? 'Saved · ' + label : 'Choose one option.';
    if (status.textContent !== message) status.textContent = message;
  }
}

const networkChoices = {
  'match-1': ['1 shared answer', 'At least one matching answer'],
  'match-2': ['2 shared answers', 'At least two matching answers'],
  fallback: ['Backup network', 'Fixed sample graph'],
};

function networkChart(graph, focus) {
  const chart = element('div', '', { className: 'network-chart' });
  chart.append(networkDiagram(graph, focus));
  return chart;
}

function profileCharts({ total, questions }) {
  const grid = element('div', '', { className: 'profile-charts' });
  for (const { label, options } of questions) {
    const card = element('section', '', { className: 'profile-chart' });
    const list = element('ul', '');
    for (const option of options) {
      const row = element('li', '');
      const caption = element('div', '', { className: 'profile-chart-caption' });
      caption.append(element('span', option.label), element('strong', String(option.count)));
      const bar = element('progress', '', { max: total, value: option.count });
      bar.setAttribute('aria-hidden', 'true');
      row.append(caption, bar);
      list.append(row);
    }
    card.append(element('h2', label), list);
    grid.append(card);
  }
  return grid;
}

function estimationSummary(results) {
  const table = element('table', '', { className: 'estimate-summary' });
  const head = element('thead', '');
  const headings = element('tr', '');
  for (const label of ['Property', 'Exact', 'Room mean', 'Mean vs exact', 'Responses']) {
    headings.append(element('th', label, { scope: 'col' }));
  }
  head.append(headings);
  const body = element('tbody', '');
  for (const { count, fields } of results) {
    for (const item of fields) {
      const row = element('tr', '');
      row.append(
        element('th', item.label, { scope: 'row' }),
        element('td', formatExact(item.exact)),
        element('td', formatEstimate(item.mean)),
        element('td', formatGap(item.difference)),
        element('td', String(count)),
      );
      body.append(row);
    }
  }
  table.append(head, body);
  const scroll = element('div', '', { className: 'estimate-table-wrap' });
  scroll.append(table);
  return scroll;
}

function estimationReadings(state, personal = false) {
  const { question, reveal } = state.estimation;
  const readings = element('div', '', { className: 'estimate-readings' });
  if (personal) readings.classList.add('estimate-readings-personal');
  else if (!state.network) readings.classList.add('estimate-readings-wide');
  readings.append(element('p', reveal.count
    ? 'Distribution of estimates · ' + reveal.count + (reveal.count === 1 ? ' response' : ' responses')
    : 'No estimates submitted.', { className: 'estimate-response-label' }));
  if (personal && reveal.count && !state.estimate) {
    readings.append(element('p', 'You did not submit an estimate for this question.', { className: 'estimate-response-label' }));
  }
  for (const [index, result] of reveal.fields.entries()) {
    const block = element('section', '', { className: 'estimate-result' });
    block.append(element('h2', result.label));
    const estimate = personal ? state.estimate?.[question.fields[index].id] ?? null : null;
    const rows = [
      ['Exact value', formatExact(result.exact), 'exact'],
      ['Room mean', formatEstimate(result.mean), 'mean'],
      ['Mean vs exact', formatGap(result.difference), 'gap'],
    ];
    if (estimate !== null) {
      rows.push(['Your estimate', String(estimate), 'personal'],
        ['Distance from exact', formatGap(estimate - result.exact), 'gap']);
    }
    const measures = element('dl', '', { className: 'estimate-measures' });
    for (const [label, value, style] of rows) {
      const item = element('div', '', { className: 'estimate-measure-' + style });
      item.append(element('dt', label), element('dd', value));
      measures.append(item);
    }
    block.append(measures);
    if (result.distribution.length) block.append(estimateChart(result, estimate));
    readings.append(block);
  }
  return readings;
}

function estimationScreen(state, personal = false) {
  const { question, number, total, reveal, focus, summary } = state.estimation;
  const panel = section(summary ? 'How close did we get?' : question.title,
    summary ? 'Room estimates on the frozen network' : question.prompt);
  panel.classList.add('network-stage', 'estimation-stage');
  if (personal && reveal) panel.classList.add('estimate-player-result');
  if (summary) {
    panel.append(estimationSummary(summary));
    return panel;
  }

  panel.prepend(tag('Question ' + number + ' / ' + total));
  const layout = element('div', '', { className: reveal && state.network && !personal ? 'estimate-layout has-reveal' : 'estimate-layout' });
  if (state.network) layout.append(networkChart(state.network, focus));
  if (reveal) {
    layout.append(estimationReadings(state, personal));
  } else {
    const tally = element('p', '', { className: 'estimate-tally' });
    tally.append(element('strong', String(state.submitted), { id: 'submitted' }), element('span', ' estimates submitted'));
    panel.append(tally);
  }
  panel.append(layout);
  if (!personal) panel.append(link('Join room ' + room, playerPage));
  return panel;
}

function bridgeScore(parent, label, value, id) {
  const block = element('div', '');
  block.append(element('strong', String(value), id ? { id } : {}), element('span', label));
  parent.append(block);
}

function bridgeGoal(game) {
  const audience = game.crossTopics ? 'pairs from different research topics' : 'pairs of participants';
  return 'Bring as many ' + audience + ' within two links of each other as possible.';
}

function bridgeScreen(state) {
  const active = state.phase === 'bridges';
  const game = state.bridges;
  const title = active ? 'Build the Bridges' : 'What changed?';
  const audience = game.crossTopics ? 'pairs from different research topics' : 'pairs of participants';
  const explanation = active ? bridgeGoal(game)
    : 'Of the ' + game.eligible + ' possible ' + audience
      + ', how many were connected directly or through one other person?';
  const panel = section(game.number === 2 ? title + ' · Round 2' : title, explanation);
  panel.classList.add('network-stage', 'bridge-stage');
  appendBridgeOverview(panel, state);
  return panel;
}

function appendBridgeOverview(panel, state, hasClock = false) {
  const active = state.phase === 'bridges';
  const game = state.bridges;
  if (game.source === 'participants') panel.append(element('p', 'This graph uses the participants in the room.', { className: 'bridge-source' }));
  const meters = element('div', '', { className: 'bridge-meters' });
  if (active) {
    if (!hasClock) bridgeScore(meters, 'Remaining', '', 'bridge-clock');
    bridgeScore(meters, 'Within two links at the start', game.before + ' / ' + game.eligible);
    bridgeScore(meters, 'New bridges', game.roundCount);
  } else {
    bridgeScore(meters, 'Within two links before the round', game.before + ' / ' + game.eligible);
    bridgeScore(meters, 'Within two links after the round', game.after + ' / ' + game.eligible);
    bridgeScore(meters, 'Pairs brought within two links', '+' + (game.after - game.before));
    bridgeScore(meters, 'New bridges', game.roundCount);
    bridgeScore(meters, 'Connected components', game.componentsBefore + ' → ' + game.componentsAfter);
  }
  if (game.roundHostLinks) bridgeScore(meters, 'Links added by the host', game.roundHostLinks);
  if (game.number === 2) bridgeScore(meters, 'Total bridges', game.count);
  panel.append(meters);
  const layout = element('div', '', { className: game.ideas?.length ? 'bridge-reveal-layout' : '' });
  layout.append(networkChart({ ...game.graph, spotlight: active ? null : game.spotlightIndex }));
  if (game.ideas?.length) {
    const ideas = element('section', '', { className: 'bridge-ideas' });
    ideas.append(element('h2', 'Ideas from the room'));
    const list = element('ol', '');
    for (const idea of game.ideas) list.append(element('li', idea));
    ideas.append(list);
    layout.append(ideas);
  }
  const caption = !active && game.roundCount
    ? 'The white bridge, added first this round, made ' + game.firstBridgeGain
      + (game.firstBridgeGain === 1 ? ' additional pair reachable.' : ' additional pairs reachable.')
    : 'Links added during the game are pink.';
  panel.append(layout);
  if (game.count || game.hostLinkCount) panel.append(element('p', caption, { className: 'bridge-source' }));
}

function clockText(seconds) {
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

function spreadScreen(state) {
  const game = state.spread;
  const winner = game.ended && game.winner !== 'tie' ? factions[game.winner] : null;
  const explanations = {
    extinction: 'Only one idea remains on the network.',
    time: 'Time is up. The result is based on current supporters.',
    host: 'The host ended the game. The result is based on current supporters.',
  };
  const title = game.ended ? winner ?? 'The two ideas drew' : 'Pizza Model vs Laplaciano';
  const panel = section(title, game.ended ? explanations[game.ended]
    : 'Meet a neighbour. The people around you influence which idea wins the encounter.');
  panel.classList.add('network-stage', 'spread-stage');
  if (winner) {
    panel.querySelector('h1').replaceChildren(
      element('span', winner, { className: 'spread-winner-name faction-' + game.winner }),
      element('span', ' has become the standard method for network renormalization!', { className: 'spread-winner-claim' }),
    );
  }
  appendSpreadOverview(panel, game);
  return panel;
}

function appendSpreadOverview(panel, game, hasClock = false) {
  const scores = element('div', '', { className: 'bridge-meters spread-meters' });
  for (const [color, label] of Object.entries(factions)) {
    bridgeScore(scores, label, game.counts[color]);
    scores.lastChild.classList.add('faction-' + color);
  }
  if (!game.ended && !hasClock) bridgeScore(scores, 'Remaining', clockText(game.seconds), 'spread-timing');
  bridgeScore(scores, 'Encounters', game.eventCount);
  panel.append(scores, networkChart(game.graph));
}

function refreshSpreadTimer(state) {
  const clock = document.getElementById('spread-timing');
  if (state.phase !== 'spread' || !clock) return;
  const cooldown = state.spreadPlayer?.cooldown ?? 0;
  const message = clockText(state.spread.seconds) + (cooldown ? ' · Next encounter in ' + cooldown + 's' : '');
  if (clock.textContent !== message) clock.textContent = message;
}

function refreshBridgeTimer(state) {
  if (state.phase !== 'bridges') return;
  const clock = document.getElementById('bridge-clock');
  if (!clock) return;
  const seconds = state.bridges.seconds;
  const stamp = clockText(seconds);
  if (clock.textContent !== stamp) clock.textContent = stamp;
}

function profileScreen(state) {
  const summary = state.profileSummary;
  const total = summary.total;
  const panel = section('How the room answered', total
    ? total + (total === 1 ? ' participant answered' : ' participants answered') + ' all three questions.'
    : 'No research answers were submitted.');
  panel.classList.add('network-stage', 'profile-stage');
  if (state.network) {
    const network = element('section', '');
    network.append(element('h2', networkChoices[state.networkSource][1]), networkChart(state.network));
    panel.append(network);
  }
  if (total) panel.append(profileCharts(summary));
  return panel;
}

function readyResults(state) {
  const summary = element('ul', '', { className: 'results' });
  for (const option of state.activity.options) {
    const row = element('li', '');
    const quantity = state.results[option.id];
    const meter = element('progress', '', { max: Math.max(state.submitted, 1), value: quantity });
    meter.setAttribute('aria-label', option.label);
    row.append(element('span', option.label), meter, element('strong', String(quantity)));
    summary.append(row);
  }
  return summary;
}

function renderScreen(state) {
  if (state.spread) {
    app.replaceChildren(spreadScreen(state));
    return;
  }
  if (state.bridges) {
    app.replaceChildren(bridgeScreen(state));
    return;
  }
  if (state.estimation) {
    app.replaceChildren(estimationScreen(state));
    return;
  }
  if (state.phase === 'network') {
    const panel = profileScreen(state);
    panel.append(link('Join room ' + room, playerPage));
    app.replaceChildren(panel);
    return;
  }
  const layout = element('div', '', { className: 'screen-grid' });
  const headings = {
    lobby: ['Complexity Quiz', state.demo ? 'Eight simulated players are ready.' : 'Scan the QR code to join on your phone.'],
    'network-setup': ['Build the network', state.demo ? 'Answer the three research questions in your player view.'
      : 'Scan the QR code and answer three questions about your research.'],
    round: [state.activity?.title, state.activity?.prompt],
    results: ['Ready check results', 'Responses from the room'],
  };
  const panel = section(...headings[state.phase]);
  panel.classList.add('screen-copy');
  panel.append(tag('Room ' + room), counts());
  if (state.phase === 'results') panel.append(readyResults(state));
  layout.append(panel);
  if (!state.demo) {
    const joinPanel = element('aside', '', { className: 'qr-card' });
    joinPanel.append(
      element('img', '', { src: '/api/qr' + roomQuery, alt: 'QR code to join room ' + room, width: 400, height: 400 }),
      element('strong', 'Join room ' + room),
      link(new URL(playerPage, location.origin).href, playerPage),
    );
    layout.append(joinPanel);
  }
  app.replaceChildren(layout);
}

function renderNetworkPreviews(panel, state) {
  const grid = element('div', '', { className: 'network-previews' });
  for (const [choice, { graph, stats }] of Object.entries(state.previews)) {
    const [label, detail] = networkChoices[choice];
    const card = element('section', '', { className: 'network-preview' });
    card.append(element('h2', label), element('p', detail));
    if (graph.nodeCount) card.append(networkDiagram(graph));
    else card.append(element('p', 'Waiting for answers.', { className: 'network-placeholder' }));
    const measures = element('dl', '', { className: 'network-measures' });
    for (const [term, value] of [
      ['Nodes', stats.nodes], ['Links', stats.links], ['Density', Math.round(stats.density * 100) + '%'],
      ['Components', stats.components], ['Largest component', stats.largest],
      ['Isolates', stats.isolates], ['Triangles', stats.triangles],
    ]) {
      const item = element('div', '');
      item.append(element('dt', term), element('dd', String(value)));
      measures.append(item);
    }
    card.append(measures);
    action(card, 'Use ' + (choice === 'fallback' ? 'backup network' : 'network · ' + label), async () => {
      await api('host/network' + roomQuery, {
        action: 'publish', choice, round: state.round, revision: state.revision,
      });
      await poll();
    });
    if (choice !== 'fallback' && graph.nodeCount < 2) card.lastChild.disabled = true;
    card.append(element('p', '', { className: 'feedback', role: 'status' }));
    grid.append(card);
  }
  panel.append(grid);
}

const gameRules = {
  'network-setup': [
    'Answer three questions about your research. Choose the closest option for each.',
    'The host builds a network from shared answers or picks a backup network.',
    'Then estimate five properties of the network. The room sees how close it got.',
  ],
  estimate: [
    'Enter your best estimate on your phone. You can revise it until the reveal.',
    'After each question, see the room’s guesses, the exact answer, and how close your own guess was.',
  ],
  bridges: [
    'Meet someone you aren’t linked to yet. If asked, choose someone with a different research topic.',
    'Both of you enter each other’s join name and a short research idea. You can use the same idea.',
    'You can add one bridge per round. Try to connect groups that are far apart.',
  ],
  spread: [
    'Two players start with different ideas. Everyone else starts neutral.',
    'If you have a colour, ask a neutral or differently coloured neighbour for their code and enter it.',
    'Local support changes the odds. Both players take the winning colour and wait 7 seconds before another encounter.',
    'You can meet the same neighbour again if you have different colours.',
    'The game ends when one idea disappears or time runs out. The idea with the most supporters wins.',
  ],
};

function refreshGameRules(state) {
  if (view === 'host') return;
  const existing = document.getElementById('game-rules');
  const eligible = state.rulesVisible && (view === 'screen' || (state.player && !state.player.nameNeedsChange))
    && (state.phase !== 'estimate' || state.estimation.number === 1);
  const rules = eligible ? gameRules[state.phase] : null;
  if (!rules) {
    existing?.remove();
    return;
  }
  if (existing) return;
  const heading = app.querySelector('h1');
  const intro = heading.nextElementSibling;
  const card = element('section', '', { id: 'game-rules', className: 'game-rules', ariaLabel: 'How to play' });
  const list = element('ul', '');
  for (const rule of rules) list.append(element('li', rule));
  card.append(element('h2', 'How to play'), list);
  (intro?.classList.contains('lede') ? intro : heading).after(card);
}

function hostGameForm(panel, state, title, buttonText, command, fields, submit) {
  const wrapper = element('form', '', { className: 'profile-form host-game-form' });
  wrapper.append(element('h2', title));
  const draftKey = state.round + '/' + command;
  const draft = hostDraft.get(draftKey);
  for (const [label, field] of fields) {
    if (draft?.[field.name] !== undefined) field.value = draft[field.name];
    wrapper.append(element('label', label, { htmlFor: field.id }), field);
  }
  const button = element('button', buttonText);
  const status = element('p', '', { className: 'feedback', role: 'status' });
  wrapper.append(button, status);
  wrapper.addEventListener('input', () => hostDraft.set(draftKey, Object.fromEntries(new FormData(wrapper))));
  wrapper.addEventListener('submit', async (event) => {
    event.preventDefault();
    button.disabled = true;
    status.textContent = '';
    try {
      await submit(Object.fromEntries(new FormData(wrapper)));
      hostDraft.delete(draftKey);
      await poll();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
  panel.append(wrapper);
}

function participantSelect(id, components, random = false) {
  const select = element('select', '', { id, name: id, required: !random });
  select.append(element('option', random ? 'Random' : 'Choose a participant', { value: '' }));
  for (const [index, component] of components.entries()) {
    const candidates = random ? component.filter(({ online }) => online) : component;
    if (random && candidates.length < 2) continue;
    const group = element('optgroup', '', { label: 'Component ' + (index + 1) });
    for (const player of candidates) group.append(element('option', player.name, { value: String(player.index) }));
    select.append(group);
  }
  return select;
}

function hostSpreadSetup(panel, state) {
  const { components, defaultMinutes } = state.spreadSetup;
  if (components.length > 1) {
    hostGameForm(panel, state, 'Connect two components', 'Add link', 'add-link', [
      ['First participant', participantSelect('from', components)],
      ['Second participant', participantSelect('to', components)],
    ], ({ from, to }) => api('host/bridges' + roomQuery, {
      action: 'add-link', round: state.round, from: Number(from), to: Number(to),
    }));
  }
  const optionalSeed = (value) => value === '' || value === undefined ? undefined : Number(value);
  hostGameForm(panel, state, 'Set up the idea game', 'Start Pizza Model vs Laplaciano', 'start-spread', [
    ['Pizza Model’s first supporter (blue)', participantSelect('blue-seed', components, true)],
    ['Laplaciano’s first supporter (red)', participantSelect('red-seed', components, true)],
    ['Time limit (minutes)', element('input', '', { id: 'duration', name: 'duration', type: 'number', min: 1,
      required: true, value: defaultMinutes })],
  ], (values) => api('host/spread' + roomQuery, { action: 'start', round: state.round,
    blueSeed: optionalSeed(values['blue-seed']), redSeed: optionalSeed(values['red-seed']), minutes: Number(values.duration) }));
}

function hostRoster(state) {
  const roster = element('section', '');
  const list = element('ul', '', { className: 'participant-list' });
  for (const { name, online } of state.participants) {
    const item = element('li', '');
    item.append(element('span', name), element('small', online ? 'Online' : 'Offline'));
    list.append(item);
  }
  roster.append(element('h2', 'Participants (' + state.joined + ')'),
    state.joined ? list : element('p', 'Waiting for participants to join.'));
  return roster;
}

function renderHost(state) {
  const explanation = {
    lobby: state.demo ? 'Eight simulated players are ready. Open Player view to join, then open the research questions here.'
      : 'Share the room link and start when everyone is ready.',
    round: 'Responses come in live. Reveal the totals when you’re ready.',
    results: 'Return to the lobby to run another round.',
    'network-setup': 'Compare the live previews, then choose which network to freeze. Only submitted profiles are included. “Other” does not create links.',
    network: 'The room can see the research answers. Start the estimation quiz when you’re ready.',
    estimate: 'Estimates are open. Check the response count before revealing.',
    'estimate-result': 'The room can see the distribution, the exact answer and the room’s mean.',
    'estimate-summary': 'The room can see the results for all five questions.',
    bridges: 'Both participants enter each other’s names and a research idea. You can end the round early.',
    'bridges-result': 'Review how the network changed and share the ideas.',
    spread: 'Encounters run in real time on the finished bridge network.',
    'spread-result': 'The room can see the final supporter counts.',
  };
  const next = {
    lobby: ['Start ready check', 'start'], round: ['Reveal results', 'reveal'], results: ['Return to lobby', 'lobby'],
  };
  const panel = section('Host controls', explanation[state.phase]);
  panel.append(tag('Room ' + room));
  if (!state.bridges && !state.spread) panel.append(counts());
  const controls = element('div', '', { className: 'controls' });
  if (!state.demo) {
    if (navigator.clipboard) action(controls, 'Copy join link', async () => {
      await navigator.clipboard.writeText(new URL(playerPage, location.origin).href);
      controls.querySelector('.feedback').textContent = 'Join link copied.';
    }, true);
    controls.append(element('a', 'Open join page', { href: playerPage, target: '_blank', rel: 'noopener', className: 'text-link' }));
    controls.append(element('a', 'Open projector view', { href: screenPage, target: '_blank', rel: 'noopener', className: 'text-link' }));
  }
  const estimateAction = {
    network: ['Start estimation quiz', 'start'],
    estimate: ['Reveal estimates', 'reveal'],
    'estimate-result': [state.estimation?.number === state.estimation?.total ? 'Show summary' : 'Next question', 'next'],
    'estimate-summary': ['Return to network', 'back'],
  }[state.phase];
  if (state.estimation && !state.estimation.summary) {
    panel.append(element('p', 'Question ' + state.estimation.number + ' / ' + state.estimation.total
      + ' · ' + state.estimation.question.title, { className: 'lede' }));
  }
  if (estimateAction) {
    const [label, command] = estimateAction;
    action(controls, label, async () => {
      await api('host/estimation' + roomQuery, { action: command, round: state.round });
      await poll();
    }, state.phase === 'estimate-summary');
  }
  const bridgeActions = {
    network: [['Start Build the Bridges', 'start']],
    'estimate-summary': [['Start Build the Bridges', 'start']],
    bridges: [['End bridge round', 'finish']],
    'bridges-result': [[state.bridges?.ideas ? 'Hide ideas' : 'Show ideas to the room', state.bridges?.ideas ? 'hide' : 'show']],
  }[state.phase] ?? [];
  if (state.phase === 'bridges-result' && state.bridges.number === 1) {
    bridgeActions.unshift(['Start second bridge round', 'next-round']);
  }
  for (const [label, command] of bridgeActions) {
    action(controls, label, async () => {
      await api('host/bridges' + roomQuery, { action: command, round: state.round });
      await poll();
    }, state.phase === 'network' || command === 'next-round');
    if (command === 'show' && !state.bridgeIdeas.length) controls.lastChild.disabled = true;
  }
  if (state.phase === 'bridges') {
    const tally = element('p', '', { className: 'bridge-clock' });
    tally.append(element('span', 'Round ' + state.bridges.number + ' · '),
      element('strong', '', { id: 'bridge-clock' }),
      element('span', ' remaining · ' + state.bridges.roundCount + ' confirmed · ' + state.pendingBridges + ' pending'));
    panel.append(tally);
  }
  if (state.demo && state.phase === 'spread') {
    action(controls, 'Simulate an encounter', async () => {
      await api('host/spread' + roomQuery, { action: 'simulate', round: state.round });
      await poll();
    }, true);
  }
  if (state.phase === 'spread') {
    action(controls, 'End idea game', async () => {
      await api('host/spread' + roomQuery, { action: 'finish', round: state.round });
      await poll();
    });
  }
  if (state.spread) {
    const scores = element('div', '', { className: 'bridge-meters spread-meters' });
    for (const [color, label] of Object.entries(factions)) {
      bridgeScore(scores, label, state.spread.counts[color]);
      scores.lastChild.classList.add('faction-' + color);
    }
    if (state.phase === 'spread') bridgeScore(scores, 'Remaining', clockText(state.spread.seconds), 'spread-timing');
    bridgeScore(scores, 'Encounters', state.spread.eventCount);
    panel.append(scores);
  }
  if (state.phase === 'bridges-result' || state.spread) {
    controls.append(link('Download ideas', '/api/host/bridge-ideas' + roomQuery));
  }
  if (state.phase === 'spread-result') {
    controls.append(link('Download all game data (JSON)', '/api/host/game-export' + roomQuery));
  }
  if (state.phase === 'bridges-result') {
    const game = state.bridges;
    const scores = element('div', '', { className: 'bridge-meters' });
    bridgeScore(scores, 'Round', game.number);
    bridgeScore(scores, 'Connected components', game.componentsBefore + ' → ' + game.componentsAfter);
    bridgeScore(scores, 'New bridges', game.roundCount);
    if (game.roundHostLinks) bridgeScore(scores, 'Links added by the host', game.roundHostLinks);
    if (game.number === 2) bridgeScore(scores, 'Total bridges', game.count);
    panel.append(scores);
  }
  if (state.phase === 'lobby' || state.phase === 'network') {
    const opening = state.phase === 'lobby';
    action(controls, opening ? 'Open research questions' : 'Reopen research questions', async () => {
      await api('host/network' + roomQuery, { action: opening ? 'open' : 'reopen', round: state.round });
      await poll();
    }, !opening);
  }
  if (state.networkVisible !== undefined) {
    const visible = state.networkVisible;
    action(controls, visible ? 'Hide network from the room' : 'Show network to the room', async () => {
      await api('host/network' + roomQuery, { action: visible ? 'hide' : 'show', round: state.round });
      await poll();
    }, true);
  }
  if (next[state.phase]) {
    const [label, command] = next[state.phase];
    action(controls, label, async () => {
      await api('host/phase' + roomQuery, { action: command, round: state.round });
      await poll();
    }, state.phase === 'lobby');
  }
  action(controls, 'Game rules · ' + (state.rulesVisible ? 'On' : 'Off'), async () => {
    await api('host/rules' + roomQuery, { visible: !state.rulesVisible });
    await poll();
  }, true);
  controls.lastChild.setAttribute('aria-pressed', String(state.rulesVisible));
  controls.append(state.demo ? link('Back to home', '/') : link('All rooms', '/host'),
    element('p', '', { className: 'feedback', role: 'status' }));
  panel.append(controls);
  if (state.spreadSetup) hostSpreadSetup(panel, state);
  if (state.phase === 'spread') {
    hostGameForm(panel, state, 'Extend the countdown', 'Add time', 'extend', [
      ['Extra minutes', element('input', '', { id: 'extra', name: 'extra', type: 'number', min: 1, value: 1, required: true })],
    ], ({ extra }) => api('host/spread' + roomQuery, { action: 'extend', round: state.round, minutes: Number(extra) }));
  }
  const graph = state.spread?.graph ?? state.bridges?.graph ?? state.network;
  if (graph) {
    const network = element('section', '');
    network.append(element('h2', state.network ? 'Frozen network' : 'Current network'), networkChart(graph));
    if (state.bridges?.count || state.bridges?.hostLinkCount) {
      network.append(element('p', 'Links added during the game are pink.', { className: 'bridge-source' }));
    }
    panel.append(network);
  }
  if (state.phase === 'bridges-result' && state.bridgeIdeas.length) {
    const ideas = element('section', '', { className: 'bridge-ideas' });
    ideas.append(element('h2', 'Shared ideas'));
    const list = element('ol', '');
    for (const { idea, participants } of state.bridgeIdeas) {
      list.append(element('li', idea + ' — ' + participants.join(' & ')));
    }
    ideas.append(list);
    panel.append(ideas);
  }
  if (state.phase === 'network-setup') {
    panel.classList.add('host-wide');
    renderNetworkPreviews(panel, state);
  }
  panel.append(hostRoster(state));
  app.replaceChildren(panel);
}

async function hostGate() {
  try {
    const { rooms } = await api('host/rooms');
    const panel = section('Complexity Quiz', 'Create a room for the workshop or reopen a rehearsal.');
    action(panel, 'Create room', async () => {
      const { code } = await api('host/rooms', {});
      location.href = '/host?room=' + code;
    });
    addDemoStart(panel);
    if (rooms.length) {
      const list = element('ul', '', { className: 'rooms' });
      for (const code of rooms) {
        const item = element('li', '');
        item.append(link('Room ' + code, '/host?room=' + code));
        list.append(item);
      }
      panel.append(list);
    }
    panel.append(element('p', '', { className: 'feedback', role: 'status' }));
    app.replaceChildren(panel);
  } catch (error) {
    if (error.status !== 401) throw error;
    showHostLogin();
  }
}

function showHostLogin() {
  renderKey = '';
  const panel = section('Host access', 'Enter the host key to manage workshop rooms.');
  form(panel, 'Host key', { type: 'password', autocomplete: 'current-password' }, 'Unlock', async (key) => {
    await api('host/login', { key });
    if (roomCode.test(room)) await poll();
    else await hostGate();
  });
  addDemoStart(panel);
  app.replaceChildren(panel);
}

function animateEncounter(state) {
  const player = state.spreadPlayer;
  document.body.dataset.spreadColor = player?.color ?? '';
  const last = player?.last;
  if (!last || !Number.isFinite(last.age) || last.age > 3500) return;

  const key = room + '/' + state.round + '/' + last.number;
  if (lastAnimatedEncounter === key) return;
  lastAnimatedEncounter = key;
  // A reload during the effect should not replay an encounter already shown on this phone.
  try {
    if (sessionStorage.getItem('quiz-encounter') === key) return;
    sessionStorage.setItem('quiz-encounter', key);
  } catch {
    // The animation still runs when the browser restricts session storage.
  }
  encounterOverlay?.remove();
  const overlay = element('div', '', { className: 'encounter-overlay encounter-winner-' + last.winner });
  if (last.blueBelow) overlay.classList.add('encounter-blue-below');
  overlay.setAttribute('aria-hidden', 'true');
  overlay.style.setProperty('--encounter-delay', Math.max(0, 750 - last.age) + 'ms');
  overlay.addEventListener('animationend', (event) => {
    if (event.animationName !== 'encounter-fade') return;
    overlay.remove();
    if (encounterOverlay === overlay) encounterOverlay = null;
  });
  document.body.append(overlay);
  encounterOverlay = overlay;
}

function updateConnection(text, type) {
  if (connection.textContent !== text) connection.textContent = text;
  connection.dataset.status = type;
}

function refreshPlayerOverview(state) {
  const overview = document.getElementById('player-room-overview');
  if (!overview) return;
  const key = state.bridges ? state.bridges.count : state.spread.eventCount;
  if (overview.dataset.count === String(key)) return;
  overview.replaceChildren();
  if (state.bridges) appendBridgeOverview(overview, state, true);
  else appendSpreadOverview(overview, state.spread, true);
  overview.dataset.count = key;
}

async function poll() {
  clearTimeout(pollTimer);
  if (polling) return;
  polling = true;
  try {
    const endpoint = { play: 'player', host: 'host/state', screen: 'state' }[view];
    const state = await api(endpoint + roomQuery);
    const bridgeKey = view === 'play' && state.phase === 'bridges' && state.bridgePlayer
      ? [JSON.stringify(state.bridgePlayer), state.demoPartners?.join(',')]
      : [state.bridges?.count, state.bridges?.hostLinkCount, Boolean(state.bridges?.ideas), state.pendingBridges];
    const playerSpread = state.spreadPlayer;
    const spreadKey = view === 'play' && state.phase === 'spread' && playerSpread
      ? [playerSpread.last?.number, JSON.stringify(playerSpread.neighbours)]
      : [state.spread?.eventCount];
    const key = [state.phase, state.round, state.player?.name, state.player?.nameNeedsChange,
      state.revision, state.networkVisible, view === 'host' ? state.rulesVisible : null,
      JSON.stringify(state.participants), ...bridgeKey, ...spreadKey].join('/');
    if (key !== renderKey) {
      const focused = document.activeElement;
      const restoreFocus = app.contains(focused) && focused.matches('input, select, textarea');
      const selection = restoreFocus && focused.selectionStart != null ? [focused.selectionStart, focused.selectionEnd] : null;
      if (view === 'play') renderPlayer(state);
      if (view === 'screen') renderScreen(state);
      if (view === 'host') renderHost(state);
      if (state.demo) app.prepend(demoNavigation());
      if (restoreFocus && current?.round === state.round && current.phase === state.phase) {
        const field = document.getElementById(focused.id);
        field?.focus({ preventScroll: true });
        if (selection) field?.setSelectionRange(...selection);
      }
      renderKey = key;
    }
    current = state;
    refreshGameRules(state);
    refreshCounts(state);
    refreshBridgeTimer(state);
    refreshSpreadTimer(state);
    if (view === 'play') {
      refreshPlayerOverview(state);
      refreshAnswer(state);
      animateEncounter(state);
    }
    reconnectDelay = view === 'play' && state.phase === 'spread' ? 600 : 1500;
    updateConnection('Live', 'live');
  } catch (error) {
    if (view === 'host' && error.status === 401) {
      updateConnection('', '');
      polling = false;
      showHostLogin();
      return;
    }
    if (error.status === 404) {
      const panel = section('Room unavailable', error.message);
      panel.append(link(view === 'host' ? 'All rooms' : 'Enter a room code', view === 'host' ? '/host' : '/play'));
      app.replaceChildren(panel);
      updateConnection('', '');
      polling = false;
      return;
    }
    updateConnection('Reconnecting…', 'reconnecting');
    reconnectDelay = Math.min(reconnectDelay * 2, 6500);
  } finally {
    polling = false;
  }
  pollTimer = setTimeout(poll, reconnectDelay);
}

function resume() {
  if (current || roomCode.test(room)) void poll();
}

window.addEventListener('online', resume);
window.addEventListener('pageshow', (event) => { if (event.persisted) resume(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && current) resume(); });

if (roomCode.test(room)) {
  void poll();
} else if (view === 'host') {
  hostGate().catch((error) => app.replaceChildren(section('Host unavailable', error.message)));
} else if (view === 'play') {
  roomEntry();
} else {
  const panel = section('Complexity Quiz', 'Play a solo demo with eight simulated participants or join a workshop room.');
  addDemoStart(panel);
  panel.append(link('Host console', '/host'), link('Join a room', '/play'));
  app.replaceChildren(panel);
}
