// A database that is a file or a folder, such as SQLite, copied per slice.
//
//   refresh  (the person) copies --source into the template. SQLite's -wal and -shm files go with it.
//   create   copies the template to <dir>/<db><extension> and prints <KEY>=<value>, where --value
//            gives the form, such as "file:{path}" (default "{path}").
//   drop     deletes the copy.
//
// --dir defaults to databases/<repo> in the tool's state folder. --source is a path in the main
// checkout, which is where the recipe runs.
import { cpSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';

import { stateHome } from '../src/paths.ts';
import { RecipeError, log, main, needText, readArgs, text, type Values } from './common.ts';

const USAGE = `usage: node copy.ts <create|drop|refresh> --source <path> [--db <name>] [--dir <folder>]
  [--repo <name>] [--print <KEY>] [--value <form with {path}>]`;

const OPTIONS = {
  source: { type: 'string' },
  db: { type: 'string' },
  dir: { type: 'string' },
  repo: { type: 'string' },
  print: { type: 'string' },
  value: { type: 'string' },
} as const;

const SIDE_FILES = ['-wal', '-shm', '-journal'];

type Layout = { source: string; dir: string; extension: string; template: string };

function layout(values: Values): Layout {
  const source = resolve(needText(values, 'source', USAGE));
  const repo = text(values, 'repo') ?? basename(process.cwd());
  const dir = resolve(text(values, 'dir') ?? join(stateHome(), 'databases', repo));
  const extension = extname(source);
  return { source, dir, extension, template: join(dir, `template${extension}`) };
}

function copyWithSides(from: string, to: string): void {
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true });
  for (const side of SIDE_FILES) {
    rmSync(`${to}${side}`, { force: true });
    if (existsSync(`${from}${side}`)) cpSync(`${from}${side}`, `${to}${side}`);
  }
}

function removeWithSides(path: string): void {
  rmSync(path, { recursive: true, force: true });
  for (const side of SIDE_FILES) rmSync(`${path}${side}`, { force: true });
}

function copyPath(place: Layout, db: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(db)) throw new RecipeError(`${db} is not a plain name`, 2);
  return join(place.dir, `${db}${place.extension}`);
}

function create(place: Layout, values: Values): void {
  const path = copyPath(place, needText(values, 'db', USAGE));
  if (!existsSync(place.template)) {
    throw new RecipeError(`the template ${place.template} does not exist. The person runs the refresh to make it`, 3);
  }
  if (existsSync(path)) throw new RecipeError(`${path} already exists, maybe from an earlier slice with this id. Drop it first`);
  copyWithSides(place.template, path);
  log(`copied the template to ${path}`);
  const key = text(values, 'print');
  if (key) process.stdout.write(`${key}=${(text(values, 'value') ?? '{path}').replaceAll('{path}', path)}\n`);
}

function drop(place: Layout, values: Values): void {
  const path = copyPath(place, needText(values, 'db', USAGE));
  removeWithSides(path);
  log(`deleted ${path}`);
}

function refresh(place: Layout): void {
  if (!existsSync(place.source)) throw new RecipeError(`${place.source} does not exist`);
  mkdirSync(place.dir, { recursive: true });
  copyWithSides(place.source, place.template);
  const size = statSync(place.template).isDirectory() ? 'a folder' : `${statSync(place.template).size} bytes`;
  log(`copied ${place.source} to the template ${place.template} (${size})`);
}

await main((argv) => {
  const { action, values } = readArgs(argv, OPTIONS, USAGE);
  const place = layout(values);
  if (action === 'create') create(place, values);
  else if (action === 'drop') drop(place, values);
  else refresh(place);
});
