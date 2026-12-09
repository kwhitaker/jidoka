import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { readText } from './files.ts';

const IMAGE = /\.(png|jpe?g|webp|gif)$/i;
const THEME = /[-_.]?(light|dark)(?=\.[a-z]+$)/gi;

const STYLE = `
body{font:14px/1.5 system-ui,sans-serif;margin:0;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.4fr);height:100vh}
pre{margin:0;padding:16px;overflow:auto;white-space:pre-wrap;border-right:1px solid #ccc;background:#fafafa}
main{overflow:auto;padding:16px}
figure{margin:0 0 24px}figcaption{font-weight:600;margin-bottom:4px}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:8px}
img{max-width:100%;border:1px solid #ccc}
:target img{outline:3px solid #f5b800}
a{color:#0b5cad}
`;

function escapeHtml(text: string, quotes = true): string {
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return quotes ? escaped.replace(/"/g, '&quot;').replace(/'/g, '&#x27;') : escaped;
}

function anchor(name: string): string {
  return `shot-${name.replace(/[^A-Za-z0-9]+/g, '-')}`;
}

function pairKey(name: string): string {
  return name.replace(THEME, '');
}

export function writeEvidencePage(sliceDir: string): string {
  const evidence = join(sliceDir, 'evidence');
  mkdirSync(evidence, { recursive: true });
  const report = readText(join(sliceDir, 'report.md')) || '(no report.md yet)';
  const shots = readdirSync(evidence)
    .filter((file) => IMAGE.test(file))
    .sort();

  const groups = new Map<string, string[]>();
  for (const shot of shots) {
    const key = pairKey(shot);
    groups.set(key, [...(groups.get(key) ?? []), shot]);
  }

  const body = escapeHtml(report, false).replace(
    /evidence\/([A-Za-z0-9._/-]+)/g,
    (whole, name: string) => {
      const target = shots.includes(name) ? name : shots.find((shot) => pairKey(shot) === name);
      return target ? `<a href="#${anchor(target)}">${escapeHtml(whole)}</a>` : escapeHtml(whole);
    },
  );

  const figures = [...groups.values()].map((files) => {
    const images = files
      .map((file) => {
        const name = escapeHtml(file);
        return `<a href="${name}" id="${anchor(file)}"><img src="${name}" alt="${name}"></a>`;
      })
      .join('');
    const layout = files.length > 1 ? 'pair' : '';
    return (
      `<figure><figcaption>${escapeHtml(files.join(', '))}</figcaption>` +
      `<div class="${layout}">${images}</div></figure>`
    );
  });

  const title = escapeHtml(basename(sliceDir));
  const page =
    `<!doctype html><meta charset="utf-8"><title>${title} evidence</title><style>${STYLE}</style>` +
    `<pre>${body}</pre><main><h1>${title}: ${shots.length} screenshots</h1>` +
    `${figures.join('') || '<p>None yet.</p>'}</main>`;
  const out = join(evidence, 'index.html');
  writeFileSync(out, page);
  return out;
}
