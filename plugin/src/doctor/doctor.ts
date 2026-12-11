// `doctor`: the machine checks and the readiness rows. It refuses on any MISS; a written waiver in
// the config is the only way past a readiness row.
import { configHash } from '../config-hash.ts';
import { ConfigError, loadConfig, repoName, type LoadedConfig } from '../config.ts';
import { isoNow } from '../files.ts';
import { topLevel } from '../git.ts';
import { GUARDRAILS_DIR, type Waiver } from '../guardrails.ts';
import { NAME } from '../name.ts';
import { loadSettings, resolvedSkills, settingsFile } from '../settings.ts';
import { VERSION } from '../version.ts';
import { machineChecks } from './machine.ts';
import { gateRows } from './gate-rows.ts';
import { findBase, readinessChecks } from './readiness.ts';
import { recordFile, writeRecord } from './record.ts';
import { miss, note, ok, type Emit, type Row } from './rows.ts';

export type DoctorOptions = { cwd: string; base?: string; machine: boolean; database?: boolean };

// `record` is the ready record doctor wrote, if it got as far as loading a config.
export type DoctorResult = { ready: boolean; waivers: Waiver[]; record?: string };

type RepoResult = { waivers: Waiver[]; loaded?: LoadedConfig };

function loadFor(repo: string, emit: Emit): LoadedConfig | undefined {
  try {
    const loaded = loadConfig(repo);
    emit(ok(`config: ${loaded.file}`));
    return loaded;
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    emit(miss('config', ...error.message.split('\n'), `To draft one from what the repo already does, run: ${NAME} guardrails init`));
    return undefined;
  }
}

// The person's own skills for optional steps. A missing one is never a MISS: the skill has a
// built-in pass for each.
function skillRows(loaded: LoadedConfig, emit: Emit): void {
  let requirements: string | undefined;
  try {
    requirements = resolvedSkills(loaded.config, loadSettings()).requirements;
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    emit(miss('settings', ...error.message.split('\n')));
    return;
  }
  emit(
    requirements
      ? ok(`requirements skill: ${requirements}`)
      : note(
          'requirements skill',
          'None named, so the skill runs its own short requirements pass. To name one of yours:',
          `${NAME} install --tool claude-code --requirements-skill <name>, or "skills": { "requirements": "<name>" } in ${settingsFile()}`,
        ),
  );
}

function repoChecks(repo: string | undefined, base: string | undefined, database: boolean, emit: Emit): RepoResult {
  if (!repo) {
    emit(miss('repo', `Run ${NAME} doctor inside a checkout of the repo the slices will change`));
    return { waivers: [] };
  }
  const loaded = loadFor(repo, emit);
  if (!loaded) return { waivers: [] };
  const found = findBase(repo, base);
  emit(found ? ok(`base: ${found.ref} (${found.commit.slice(0, 10)})`) : miss('base', base ? `${base} is not a commit here` : 'No origin HEAD, main or master here; pass --base <branch>'));
  const context = { repo, config: loaded.config, configDir: loaded.dir, base: found, emit, database };
  readinessChecks(context);
  gateRows(context);
  emit(ok(`generic rules: ${GUARDRAILS_DIR}`));
  skillRows(loaded, emit);
  return { waivers: loaded.config.guardrails.waivers, loaded };
}

export async function runDoctor(options: DoctorOptions, print: Emit): Promise<DoctorResult> {
  let ready = true;
  const emit: Emit = (row: Row) => {
    if (row.status === 'miss') ready = false;
    print(row);
  };
  const repo = topLevel(options.cwd);
  if (options.machine) {
    await machineChecks(emit, repo);
  }
  const { waivers, loaded } = repoChecks(repo, options.base, options.database === true, emit);
  if (!repo || !loaded) {
    return { ready, waivers };
  }
  const name = repoName(repo);
  writeRecord(name, {
    ...configHash(loaded),
    version: VERSION,
    ready,
    machine: options.machine,
    checkout: repo,
    time: isoNow(),
    waivers,
  });
  return { ready, waivers, record: recordFile(name) };
}
