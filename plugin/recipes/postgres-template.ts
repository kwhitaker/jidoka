// A Postgres database per slice, cloned from an idle template.
//
//   refresh  (the person) builds the template from the source database. It clones the source when
//            nothing is connected to it, and otherwise copies it with pg_dump, so the main API may
//            keep running. The template then refuses connections, so a clone from it never waits.
//   create   clones the template into --db and prints <KEY>=<the slice's URL>. With --libpq it also
//            prints PGHOST, PGPORT, PGUSER, PGPASSWORD and PGDATABASE, so psql needs no URL.
//   drop     drops --db, also while something is connected to it.
//
// The source URL comes from --url, or from a dotenv file with --url-from <file>:<KEY>. Its password
// reaches psql and pg_dump only through PGPASSWORD, never on a command line.
import { RecipeError, commandArg, log, main, needText, pipeCommands, readArgs, runCommand, text, valueFromEnvFile, type Values } from './common.ts';

const USAGE = `usage: node postgres-template.ts <create|drop|refresh> (--url <url> | --url-from <file>:<KEY>)
  [--db <name>] [--template <name>] [--print <KEY>] [--libpq] [--maintenance <database>]
  [--psql <command or JSON list>] [--pg-dump <command or JSON list>]`;

const OPTIONS = {
  url: { type: 'string' },
  'url-from': { type: 'string' },
  db: { type: 'string' },
  template: { type: 'string' },
  print: { type: 'string' },
  libpq: { type: 'boolean' },
  maintenance: { type: 'string' },
  psql: { type: 'string' },
  'pg-dump': { type: 'string' },
} as const;

type Server = {
  // The source URL as the app reads it, password and query included.
  source: URL;
  sourceDb: string;
  password: string;
  env: NodeJS.ProcessEnv;
  psql: string[];
  pgDump: string[];
  maintenance: string;
};

function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function quoteLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

// A URL for psql and pg_dump: no password, and no query, since psql refuses keys it does not know,
// such as Prisma's `schema`.
function connection(server: Pick<Server, 'source'>, database: string): string {
  const url = new URL(server.source.href);
  url.password = '';
  url.search = '';
  url.pathname = `/${encodeURIComponent(database)}`;
  return url.href;
}

// The URL the slice API uses: the source URL with another database name.
function sliceUrl(source: URL, database: string): string {
  const url = new URL(source.href);
  url.pathname = `/${encodeURIComponent(database)}`;
  return url.href;
}

function readServer(values: Values): { server: Server; key: string } {
  const direct = text(values, 'url');
  const from = text(values, 'url-from');
  if (!direct && !from) throw new RecipeError(`give --url or --url-from\n${USAGE}`, 2);
  const found = from ? valueFromEnvFile(from) : { key: 'DATABASE_URL', value: direct ?? '' };
  let source: URL;
  try {
    source = new URL(found.value);
  } catch {
    throw new RecipeError(`the database URL from ${from ?? '--url'} is not a URL`);
  }
  if (!/^postgres(ql)?:$/.test(source.protocol)) throw new RecipeError(`the database URL from ${from ?? '--url'} is not a postgres URL`);
  const sourceDb = decodeURIComponent(source.pathname.replace(/^\//, ''));
  if (!sourceDb) throw new RecipeError('the database URL names no database');
  const password = decodeURIComponent(source.password);
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (password) env.PGPASSWORD = password;
  const server: Server = {
    source,
    sourceDb,
    password,
    env,
    psql: commandArg(text(values, 'psql'), ['psql']),
    pgDump: commandArg(text(values, 'pg-dump'), ['pg_dump']),
    maintenance: text(values, 'maintenance') ?? 'postgres',
  };
  return { server, key: text(values, 'print') ?? found.key };
}

function hidePassword(server: Server, output: string): string {
  return server.password ? output.replaceAll(server.password, '***') : output;
}

function sql(server: Server, statement: string, database = server.maintenance): string {
  const run = runCommand([...server.psql, '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-d', connection(server, database), '-c', statement], { env: server.env });
  if (run.status !== 0) throw new RecipeError(`psql failed: ${hidePassword(server, run.stderr).trim()}`);
  return run.stdout.trim();
}

function exists(server: Server, database: string): boolean {
  return sql(server, `SELECT 1 FROM pg_database WHERE datname = ${quoteLiteral(database)}`) === '1';
}

function templateName(server: Server, values: Values): string {
  return text(values, 'template') ?? `${server.sourceDb}_slice_template`;
}

function create(server: Server, values: Values, key: string): void {
  const db = needText(values, 'db', USAGE);
  const template = templateName(server, values);
  if (!exists(server, template)) {
    throw new RecipeError(`the template ${template} does not exist. The person runs the refresh to make it`, 3);
  }
  if (exists(server, db)) {
    throw new RecipeError(`the database ${db} already exists, maybe from an earlier slice with this id. Drop it first`);
  }
  sql(server, `CREATE DATABASE ${quoteIdent(db)} TEMPLATE ${quoteIdent(template)}`);
  log(`created ${db} from ${template}`);
  process.stdout.write(`${key}=${sliceUrl(server.source, db)}\n`);
  if (values.libpq === true) process.stdout.write(libpqLines(server, db));
}

// The libpq variables for the slice database. A Prisma URL carries keys psql refuses, such as `schema`.
function libpqLines(server: Server, database: string): string {
  const url = server.source;
  const lines = [
    `PGHOST=${url.hostname}`,
    `PGPORT=${url.port || '5432'}`,
    `PGUSER=${decodeURIComponent(url.username)}`,
    `PGDATABASE=${database}`,
  ];
  if (server.password) lines.push(`PGPASSWORD=${server.password}`);
  return `${lines.join('\n')}\n`;
}

function drop(server: Server, values: Values): void {
  const db = needText(values, 'db', USAGE);
  if (db === server.sourceDb) throw new RecipeError(`refusing to drop ${db}: it is the source database`);
  sql(server, `DROP DATABASE IF EXISTS ${quoteIdent(db)} WITH (FORCE)`);
  log(`dropped ${db}`);
}

async function refresh(server: Server, values: Values): Promise<void> {
  const template = templateName(server, values);
  if (template === server.sourceDb) throw new RecipeError(`the template cannot be the source database ${template}`);
  if (exists(server, template)) {
    sql(server, `ALTER DATABASE ${quoteIdent(template)} WITH IS_TEMPLATE false`);
    sql(server, `DROP DATABASE ${quoteIdent(template)} WITH (FORCE)`);
  }
  try {
    sql(server, `CREATE DATABASE ${quoteIdent(template)} TEMPLATE ${quoteIdent(server.sourceDb)}`);
    log(`cloned ${server.sourceDb} into ${template}`);
  } catch (error) {
    if (!(error instanceof RecipeError) || !/being accessed by other users/.test(error.message)) throw error;
    log(`${server.sourceDb} has connections, so the copy uses pg_dump`);
    sql(server, `CREATE DATABASE ${quoteIdent(template)}`);
    const dump = [...server.pgDump, '--no-owner', '--no-privileges', '-d', connection(server, server.sourceDb)];
    const load = [...server.psql, '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-d', connection(server, template)];
    const piped = await pipeCommands(dump, load, server.env);
    if (piped.status !== 0) {
      sql(server, `DROP DATABASE IF EXISTS ${quoteIdent(template)}`);
      throw new RecipeError(`the copy failed: ${hidePassword(server, piped.stderr).trim()}`);
    }
    log(`copied ${server.sourceDb} into ${template}`);
  }
  sql(server, `ALTER DATABASE ${quoteIdent(template)} WITH IS_TEMPLATE true ALLOW_CONNECTIONS false`);
  log(`${template} is ready; new slice databases start from it`);
}

await main(async (argv) => {
  const { action, values } = readArgs(argv, OPTIONS, USAGE);
  const { server, key } = readServer(values);
  if (action === 'create') create(server, values, key);
  else if (action === 'drop') drop(server, values);
  else await refresh(server, values);
});
