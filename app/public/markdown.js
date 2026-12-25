// 最小限の Markdown 表示。DOM を直接組み立てるので、本文中の HTML は実行されない。
import { h } from './dom.js';

function inline(text) {
  const parts = [];
  const pattern = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    parts.push(text.slice(last, match.index));
    const [all, code, bold, label, href] = match;
    if (code) parts.push(h('code', {}, code));
    else if (bold) parts.push(h('strong', {}, inline(bold)));
    else if (/^https?:\/\//.test(href)) parts.push(h('a', { href, target: '_blank', rel: 'noreferrer' }, label));
    else parts.push(h('span', { title: href }, label));
    last = match.index + all.length;
  }
  parts.push(text.slice(last));
  return parts;
}

const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());
const LIST = /^\s*(?:[-*+]|(\d+)[.)])\s+(.*)$/;
const BLOCK = /^(#{1,6}\s|```|>|\s*(?:[-*+]|\d+[.)])\s|---+\s*$)/;

export function renderMarkdown(source) {
  const lines = source.split(/\r?\n/);
  const blocks = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];

    if (!line.trim()) {
      index += 1;
    } else if (line.startsWith('```')) {
      const code = [];
      index += 1;
      while (index < lines.length && !lines[index].startsWith('```')) code.push(lines[index++]);
      index += 1;
      blocks.push(h('pre', {}, h('code', {}, code.join('\n'))));
    } else if (/^#{1,6}\s/.test(line)) {
      const [, marks, text] = line.match(/^(#+)\s+(.*)$/) ?? [null, '#', ''];
      blocks.push(h(`h${Math.min(marks.length, 4)}`, {}, inline(text)));
      index += 1;
    } else if (/^---+\s*$/.test(line)) {
      blocks.push(h('hr'));
      index += 1;
    } else if (line.startsWith('>')) {
      const quote = [];
      while (lines[index]?.startsWith('>')) quote.push(lines[index++].replace(/^>\s?/, ''));
      blocks.push(h('blockquote', {}, inline(quote.join(' '))));
    } else if (LIST.test(line)) {
      const list = h(line.match(LIST)[1] ? 'ol' : 'ul');
      while (LIST.test(lines[index] ?? '')) list.append(h('li', {}, inline(lines[index++].match(LIST)[2])));
      blocks.push(list);
    } else if (line.includes('|') && /^[\s|:-]+$/.test(lines[index + 1] ?? '') && lines[index + 1].includes('-')) {
      const head = h('tr', {}, cells(line).map((cell) => h('th', {}, inline(cell))));
      const rows = [];
      index += 2;
      while (lines[index]?.includes('|')) rows.push(h('tr', {}, cells(lines[index++]).map((cell) => h('td', {}, inline(cell)))));
      blocks.push(h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, head), h('tbody', {}, rows))));
    } else {
      const paragraph = [line];
      index += 1;
      while (lines[index]?.trim() && !BLOCK.test(lines[index])) paragraph.push(lines[index++]);
      blocks.push(h('p', {}, paragraph.flatMap((text, row) => [row ? h('br') : null, ...inline(text)])));
    }
  }
  return blocks;
}
