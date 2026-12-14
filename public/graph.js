const svgNamespace = 'http://www.w3.org/2000/svg';
const width = 720;
const height = 400;
const palette = ['#c6ff6a', '#c4afff', '#72e1db', '#ffbfa2'];

export function svgNode(tag, attributes) {
  const node = document.createElementNS(svgNamespace, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

function graphGroups(graph) {
  const adjacent = Array.from({ length: graph.nodeCount }, () => []);
  for (const [a, b] of graph.edges) {
    adjacent[a].push(b);
    adjacent[b].push(a);
  }

  const groups = [];
  const seen = new Set();
  for (let start = 0; start < graph.nodeCount; start++) {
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
    groups.push(queue);
  }
  return groups.sort((a, b) => b.length - a.length);
}

function placeNodes(graph) {
  const groups = graphGroups(graph);
  const dominant = groups.length > 1 && groups[0].length > graph.nodeCount / 2;
  const count = groups.length - Number(dominant);
  const columns = Math.max(1, Math.ceil(Math.sqrt(count * (dominant ? 0.7 : 1.5))));
  const rows = Math.max(1, Math.ceil(count / columns));
  const split = dominant ? width * 0.68 : 0;
  const positions = [];

  groups.forEach((group, index) => {
    const prominent = dominant && index === 0;
    const slot = index - Number(dominant);
    const cellWidth = prominent ? split : (width - split) / columns;
    const cellHeight = prominent ? height : height / rows;
    const cx = prominent ? split / 2 : split + (slot % columns + 0.5) * cellWidth;
    const cy = prominent ? height / 2 : (Math.floor(slot / columns) + 0.5) * cellHeight;

    group.forEach((node, offset) => {
      const angle = offset * Math.PI * 2 / group.length - Math.PI / 2;
      const inner = group.length >= 12 && offset % 3 === 0 ? 0.52 : 1;
      const radius = group.length === 1 ? 0 : inner * Math.min(0.39, 0.1 + group.length * 0.035);
      positions[node] = {
        x: cx + Math.cos(angle) * radius * cellWidth,
        y: cy + Math.sin(angle) * radius * cellHeight,
        radius: Math.min(9, Math.min(cellWidth, cellHeight) / (Math.sqrt(group.length) * 4 + 2)),
        color: palette[index % palette.length],
      };
    });
  });
  return positions;
}

export function networkDiagram(graph, focus = []) {
  const svg = svgNode('svg', {
    viewBox: '0 0 ' + width + ' ' + height,
    role: 'img',
    'aria-label': 'Undirected network diagram',
  });
  const points = placeNodes(graph);
  if (graph.colors) svg.setAttribute('aria-label', 'Network diagram showing Pizza Model, Laplaciano and neutral players');
  const highlighted = new Set(focus);
  if (highlighted.size) svg.setAttribute('aria-label', 'Undirected network diagram with the largest component highlighted');
  const lines = svgNode('g', { class: 'graph-edges' });
  const nodes = svgNode('g', { class: 'graph-nodes' });
  for (const [a, b] of graph.edges) {
    lines.append(svgNode('line', {
      x1: points[a].x, y1: points[a].y, x2: points[b].x, y2: points[b].y,
      class: highlighted.size && !highlighted.has(a) ? 'graph-dimmed' : '',
    }));
  }
  for (const [index, [a, b]] of (graph.bridges ?? []).entries()) {
    lines.append(svgNode('line', {
      x1: points[a].x, y1: points[a].y, x2: points[b].x, y2: points[b].y, class: index === graph.spotlight ? 'graph-bridge graph-bridge-spotlight' : 'graph-bridge',
    }));
  }
  points.forEach((point, index) => {
    nodes.append(svgNode('circle', {
      cx: point.x, cy: point.y, r: point.radius,
      fill: highlighted.has(index) ? palette[0] : point.color,
      class: graph.colors ? 'graph-faction-' + graph.colors[index]
        : highlighted.size && !highlighted.has(index) ? 'graph-dimmed' : '',
    }));
  });
  svg.append(lines, nodes);
  return svg;
}
