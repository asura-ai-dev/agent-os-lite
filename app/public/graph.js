// ノード（ボタン）と SVG の曲線を重ねて、記憶グラフを描く。
import { h, replace } from './dom.js';

const SVG = 'http://www.w3.org/2000/svg';

function svg(tag, attributes, ...children) {
  const element = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  element.append(...children);
  return element;
}

// 2つのノードの位置関係から、曲線の4点を決める。
function route(from, to) {
  const a = { ...from, cx: from.x + from.w / 2, cy: from.y + from.h / 2 };
  const b = { ...to, cx: to.x + to.w / 2, cy: to.y + to.h / 2 };
  const sameColumn = Math.abs(a.x - b.x) < a.w / 2;
  const right = b.x > a.x ? 1 : -1;

  if (sameColumn) {
    const down = b.y > a.y;
    const [y1, y2] = down ? [a.y + a.h, b.y] : [a.y, b.y + b.h];
    return [[a.cx, y1], [a.cx, (y1 + y2) / 2], [b.cx, (y1 + y2) / 2], [b.cx, y2]];
  }
  const [x1, x2] = right > 0 ? [a.x + a.w, b.x] : [a.x, b.x + b.w];
  const middle = (x1 + x2) / 2;
  return [[x1, a.cy], [middle, a.cy], [middle, b.cy], [x2, b.cy]];
}

/**
 * nodes: [{ id, x, y, w, h, className, label, content }]
 * edges: [{ from, to, tone }]  tone: '' | 'dashed' | 'accent'
 */
export function drawGraph(container, { name, nodes, edges, onSelect }) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const width = Math.max(...nodes.map((node) => node.x + node.w)) + 88;
  const height = Math.max(...nodes.map((node) => node.y + node.h)) + 56;

  const markers = ['plain', 'dashed', 'accent'].map((tone) => svg('marker', {
    id: `${name}-${tone}`, viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 8, markerHeight: 8,
    orient: 'auto', markerUnits: 'userSpaceOnUse',
  }, svg('path', { class: `edge-head ${tone}`, d: 'M0 0L8 4L0 8z' })));

  const lines = [];
  for (const edge of edges) {
    const [from, to] = [byId.get(edge.from), byId.get(edge.to)];
    if (!from || !to) continue;
    const [p, c1, c2, q] = route(from, to).map((point) => point.join(' '));
    lines.push(svg('path', { class: `edge ${edge.tone ?? ''}`, d: `M${p}C${c1} ${c2} ${q}`, 'marker-end': `url(#${name}-${edge.tone || 'plain'})` }));
  }

  const graph = h('div', { class: 'graph' },
    svg('svg', { width, height, 'aria-hidden': 'true' }, svg('defs', {}, ...markers), ...lines),
    nodes.map((node) => {
      const button = h('button', {
        class: `node ${node.className ?? ''}`, type: 'button', 'aria-pressed': String(Boolean(node.selected)),
        data: { key: `node:${node.id}`, node: node.id }, onclick: () => onSelect(node.id),
      }, node.content);
      Object.assign(button.style, { left: `${node.x}px`, top: `${node.y}px`, width: `${node.w}px`, height: `${node.h}px` });
      return button;
    }));
  Object.assign(graph.style, { width: `${width}px`, height: `${height}px` });
  replace(container, graph);
}
