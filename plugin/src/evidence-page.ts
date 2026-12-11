import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { readText } from './files.ts';

const IMAGE = /\.(png|jpe?g|webp|gif)$/i;
const API_CALL = /\.api\.json$/i;
const THEME = /[-_.]?(light|dark)(?=\.[a-z]+$)/gi;

const STYLE = `
body{font:14px/1.5 system-ui,sans-serif;margin:0;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.4fr);height:100vh}
pre{margin:0;padding:16px;overflow:auto;white-space:pre-wrap;border-right:1px solid #ccc;background:#fafafa}
main{overflow:auto;padding:16px}
figure{margin:0 0 24px}figcaption{font-weight:600;margin-bottom:4px}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:8px}
img{max-width:100%;border:1px solid #ccc}
:target img,:target .call{outline:3px solid #f5b800}
.call{display:grid;grid-template-columns:1fr 1fr;gap:8px}.call pre{border:1px solid #ccc;font-size:12px;max-height:480px}
.pass{color:#1a7f37}.fail{color:#cf222e}
a{color:#0b5cad}
`;

function escapeHtml(text: string, quotes = true): string {
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return quotes ? escaped.replace(/"/g, '&quot;').replace(/'/g, '&#x27;') : escaped;
}

function anchor(name: string): string {
  return `shot-${name.replace(/[^A-Za-z0-9]+/g, '-')}`;
}

type CallFile = {
  method?: string;
  url?: string;
  request?: { headers?: Record<string, unknown>; body?: unknown };
  response?: { status?: number; statusText?: string; headers?: Record<string, unknown>; body?: unknown; ms?: number };
  error?: string;
  checks?: { name?: string; passed?: boolean; error?: string }[];
};

function shown(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value ?? null, null, 2);
}

function headerLines(headers: Record<string, unknown> | undefined): string {
  return Object.entries(headers ?? {})
    .map(([name, value]) => `${name}: ${Array.isArray(value) ? value.join(', ') : String(value)}`)
    .join('\n');
}

// One API call as two panels, the request and the response, with its checks above them.
function callFigure(folder: string, file: string): string {
  let call: CallFile;
  try {
    call = JSON.parse(readText(join(folder, file))) as CallFile;
  } catch {
    return `<figure id="${anchor(file)}"><figcaption>${escapeHtml(file)}: not readable</figcaption></figure>`;
  }
  const status = call.response ? `${call.response.status ?? '?'} ${call.response.statusText ?? ''}`.trim() : `no response: ${call.error ?? ''}`;
  const checks = (call.checks ?? [])
    .map((check) => `<li class="${check.passed ? 'pass' : 'fail'}">${check.passed ? 'pass' : 'FAIL'} ${escapeHtml(check.name ?? '')}${check.error ? `: ${escapeHtml(check.error)}` : ''}</li>`)
    .join('');
  const request = `${call.method ?? ''} ${call.url ?? ''}\n${headerLines(call.request?.headers)}\n\n${call.request?.body === undefined ? '' : shown(call.request.body)}`;
  const response = `${status}${call.response?.ms === undefined ? '' : ` (${call.response.ms} ms)`}\n${headerLines(call.response?.headers)}\n\n${call.response?.body === undefined ? '' : shown(call.response.body)}`;
  return (
    `<figure id="${anchor(file)}"><figcaption><a href="${escapeHtml(file)}">${escapeHtml(file)}</a>: ${escapeHtml(`${call.method ?? ''} ${call.url ?? ''} -> ${status}`)}</figcaption>` +
    `${checks ? `<ul>${checks}</ul>` : ''}<div class="call"><pre>${escapeHtml(request, false)}</pre><pre>${escapeHtml(response, false)}</pre></div></figure>`
  );
}

function pairKey(name: string): string {
  return name.replace(THEME, '');
}

export function writeEvidencePage(sliceDir: string): string {
  const evidence = join(sliceDir, 'evidence');
  mkdirSync(evidence, { recursive: true });
  const report = readText(join(sliceDir, 'report.md')) || '(no report.md yet)';
  const files = readdirSync(evidence).sort();
  const shots = files.filter((file) => IMAGE.test(file));
  const calls = files.filter((file) => API_CALL.test(file));

  const groups = new Map<string, string[]>();
  for (const shot of shots) {
    const key = pairKey(shot);
    groups.set(key, [...(groups.get(key) ?? []), shot]);
  }

  const body = escapeHtml(report, false).replace(
    /evidence\/([A-Za-z0-9._/-]+)/g,
    (whole, name: string) => {
      const target = shots.includes(name) || calls.includes(name) ? name : shots.find((shot) => pairKey(shot) === name);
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
    `<pre>${body}</pre><main><h1>${title}: ${shots.length} screenshots, ${calls.length} API calls</h1>` +
    `${[...figures, ...calls.map((call) => callFigure(evidence, call))].join('') || '<p>None yet.</p>'}</main>`;
  const out = join(evidence, 'index.html');
  writeFileSync(out, page);
  return out;
}
