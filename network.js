const other = ['other', 'Other'];

function question(id, label, options) {
  return { id, label, options: [...options, other].map(([id, label]) => ({ id, label })) };
}

export const networkQuestions = [
  question('topic', 'What do you study?', [
    ['networks', 'Complex networks & collective dynamics'],
    ['physical', 'Statistical physics, materials & quantum systems'],
    ['society', 'Social behaviour, information & culture'],
    ['economy', 'Economies, innovation & production'],
    ['cities', 'Cities, mobility, transport & energy'],
    ['brain', 'Brains, cognition & learning systems'],
    ['life', 'Living systems, health & the environment'],
  ]),
  question('method', 'What methods do you use?', [
    ['theory', 'Analytical theory & mathematical modelling'],
    ['simulation', 'Numerical simulations, agents & dynamical models'],
    ['graph', 'Network analysis & graph algorithms'],
    ['inference', 'Statistics, inference & data analysis'],
    ['ml', 'Machine learning & AI'],
    ['spatial', 'Spatial analysis & time-series modelling'],
    ['experiment', 'Experiments, surveys & field measurements'],
  ]),
  question('material', 'What do you work with?', [
    ['interaction', 'Contact, interaction & link data'],
    ['online', 'Text, online traces & scientific publications'],
    ['records', 'Economic, institutional & population records'],
    ['mobility', 'Maps, mobility traces & sensor data'],
    ['biological', 'Biological, neural & behavioural measurements'],
    ['physical', 'Signals and measurements from physical systems'],
    ['synthetic', 'Simulated or synthetic data'],
    ['equations', 'Equations & abstract models'],
  ]),
];

export function validProfile(profile) {
  return profile && typeof profile === 'object' && !Array.isArray(profile)
    && Object.keys(profile).length === networkQuestions.length
    && networkQuestions.every(({ id, options }) => options.some((option) => option.id === profile[id]));
}

export function summarizeProfiles(profiles) {
  return {
    total: profiles.length,
    questions: networkQuestions.map(({ id, label, options }) => {
      const counts = new Map();
      for (const profile of profiles) {
        const answer = profile[id];
        counts.set(answer, (counts.get(answer) ?? 0) + 1);
      }
      return {
        label,
        options: options.map((option) => ({ label: option.label, count: counts.get(option.id) ?? 0 })),
      };
    }),
  };
}

export function linkProfiles(profiles, threshold) {
  const edges = [];
  for (let a = 0; a < profiles.length; a++) {
    for (let b = a + 1; b < profiles.length; b++) {
      const matches = networkQuestions.filter(({ id }) =>
        profiles[a][id] && profiles[a][id] !== 'other' && profiles[a][id] === profiles[b][id]).length;
      if (matches >= threshold) edges.push([a, b]);
    }
  }
  return { nodeCount: profiles.length, edges };
}

// A fixed, anonymous backup with a main component, a smaller component, and an isolate.
export const fallbackGraph = {
  nodeCount: 24,
  edges: [
    [0, 1], [0, 2], [0, 3], [1, 2], [1, 4], [2, 3], [2, 4], [3, 5], [4, 5], [4, 6],
    [6, 7], [6, 8], [7, 8], [7, 9], [8, 10], [9, 10], [9, 11], [10, 11],
    [11, 12], [12, 13], [12, 14], [13, 14], [13, 15], [14, 16], [15, 16], [15, 17], [16, 17],
    [18, 19], [18, 20], [19, 20], [20, 21], [21, 22], [19, 22],
  ],
};

export function graphData({ nodeCount, edges }) {
  const adjacent = Array.from({ length: nodeCount }, () => new Set());
  for (const [a, b] of edges) {
    adjacent[a].add(b);
    adjacent[b].add(a);
  }

  const seen = new Set();
  const components = [];
  for (let start = 0; start < nodeCount; start++) {
    if (seen.has(start)) continue;
    const queue = [start];
    seen.add(start);
    for (const node of queue) {
      for (const neighbor of adjacent[node]) {
        if (seen.has(neighbor)) continue;
        seen.add(neighbor);
        queue.push(neighbor);
      }
    }
    components.push(queue);
  }

  return { adjacent, components };
}

function graphSummary({ nodeCount, edges }, { adjacent, components }) {
  let triangles = 0;
  for (const [a, b] of edges) {
    for (const c of adjacent[b]) {
      if (c > b && adjacent[a].has(c)) triangles++;
    }
  }

  const sizes = components.map((component) => component.length);
  return {
    nodes: nodeCount,
    links: edges.length,
    density: nodeCount > 1 ? 2 * edges.length / (nodeCount * (nodeCount - 1)) : 0,
    components: components.length,
    largest: Math.max(0, ...sizes),
    isolates: sizes.filter((size) => size === 1).length,
    triangles,
  };
}

export function describeGraph(graph) {
  return graphSummary(graph, graphData(graph));
}

export function measureNetwork(graph) {
  const data = graphData(graph);
  const component = data.components.reduce((largest, group) =>
    group.length > largest.length ? group : largest, []);
  let diameter = 0;
  for (const start of component) {
    const distance = new Map([[start, 0]]);
    const queue = [start];
    for (const node of queue) {
      for (const neighbor of data.adjacent[node]) {
        if (distance.has(neighbor)) continue;
        const steps = distance.get(node) + 1;
        distance.set(neighbor, steps);
        queue.push(neighbor);
        diameter = Math.max(diameter, steps);
      }
    }
  }

  return {
    ...graphSummary(graph, data),
    'max-degree': Math.max(0, ...data.adjacent.map((neighbors) => neighbors.size)),
    'mean-degree': graph.nodeCount ? 2 * graph.edges.length / graph.nodeCount : 0,
    diameter,
    component,
  };
}

export function networkPreviews(profiles) {
  const graphs = {
    'match-1': linkProfiles(profiles, 1),
    'match-2': linkProfiles(profiles, 2),
    fallback: fallbackGraph,
  };
  return Object.fromEntries(Object.entries(graphs).map(([id, graph]) =>
    [id, { graph, stats: describeGraph(graph) }]));
}
