const field = (id, label, decimal = false) => ({ id, label, decimal });

export const estimateQuestions = [
  {
    title: 'How many links are there?',
    prompt: 'Count each link once.',
    fields: [field('links', 'Links')],
  },
  {
    title: 'How many triangles are there?',
    prompt: 'A triangle is a set of three nodes with all three links present.',
    fields: [field('triangles', 'Triangles')],
  },
  {
    title: 'How many connected components are there?',
    prompt: 'An isolated node counts as one component.',
    fields: [field('components', 'Connected components')],
  },
  {
    title: 'What are the maximum and mean degrees?',
    prompt: 'Degree is the number of neighbours of a node. Include isolated nodes in the mean.',
    fields: [field('max-degree', 'Maximum degree'), field('mean-degree', 'Mean degree', true)],
  },
  {
    title: 'What is the diameter of the highlighted component?',
    prompt: 'Find the longest shortest path within the highlighted largest component. Give its length in links.',
    fields: [field('diameter', 'Diameter')],
  },
];

export function validEstimates(question, values, n) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) return false;
  const limits = {
    links: n * (n - 1) / 2,
    triangles: n * (n - 1) * (n - 2) / 6,
    components: n,
    'max-degree': n - 1,
    'mean-degree': n - 1,
    diameter: n - 1,
  };
  return Object.keys(values).length === question.fields.length && question.fields.every(({ id, decimal }) => {
    const number = values[id];
    return Number.isFinite(number) && number >= 0 && number <= limits[id] && (decimal || Number.isInteger(number));
  });
}

export function revealEstimates(question, votes, exact) {
  const ballots = Object.values(votes);
  return {
    count: ballots.length,
    fields: question.fields.map(({ id, label, decimal }) => {
      const byValue = new Map();
      let sum = 0;
      for (const vote of ballots) {
        const value = vote[id];
        byValue.set(value, (byValue.get(value) ?? 0) + 1);
        sum += value;
      }
      const mean = ballots.length ? sum / ballots.length : null;
      return {
        label,
        decimal,
        exact: exact[id],
        mean,
        difference: mean === null ? null : mean - exact[id],
        distribution: [...byValue].sort(([a], [b]) => a - b),
      };
    }),
  };
}
