import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { PLUGIN, REPO, read, tempDir, removeDir, write } from './helpers.ts';
import { Sandbox } from './sandbox.ts';

const ADAPTER = join(PLUGIN, 'adapters', 'claude-code');
const HOOK = join(ADAPTER, 'hook.ts');

type Run = { status: number; stdout: string; stderr: string };
type Json = Record<string, unknown>;

function readJson(path: string): Json {
  return JSON.parse(readFileSync(path, 'utf8')) as Json;
}

function hookSpecific(run: Run): Json {
  return (JSON.parse(run.stdout) as { hookSpecificOutput: Json }).hookSpecificOutput;
}

describe('Claude Code hook adapter', () => {
  let box: Sandbox;
  let userHome: string;

  beforeEach(() => {
    box = new Sandbox();
    userHome = tempDir('jidoka-user-');
    box.env = { ...box.env, HOME: userHome, USERPROFILE: userHome };
  });

  afterEach(() => {
    box.cleanup();
    removeDir(userHome);
  });

  function run(kind: string, input: unknown, env: NodeJS.ProcessEnv = {}, raw?: string): Run {
    const result = spawnSync(process.execPath, [HOOK, kind], {
      input: raw ?? JSON.stringify(input),
      cwd: box.main,
      env: { ...box.env, ...env },
      encoding: 'utf8',
    });
    return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  }

  function claude(extra: Json = {}): Json {
    return { session_id: Sandbox.SESSION, cwd: box.main, ...extra };
  }

  function clockLines(): string[] {
    const path = box.sliceFile('clock.log');
    return existsSync(path) ? read(path).split('\n').filter(Boolean) : [];
  }

  function editConfig(change: (config: Json) => void): void {
    const path = join(box.configDir, 'config.json');
    const config = readJson(path);
    change(config);
    write(path, JSON.stringify(config));
  }

  function writeSettings(settings: Json): void {
    write(join(box.env.XDG_CONFIG_HOME ?? '', 'jidoka', 'settings.json'), JSON.stringify(settings));
  }

  describe('session-start', () => {
    it('records the plugin folder and prints nothing', () => {
      const result = run('session-start', claude({ hook_event_name: 'SessionStart' }));
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, '');
      const recorded = read(join(box.home, 'plugin-root')).trim();
      assert.equal(realpathSync.native(recorded), realpathSync.native(PLUGIN));
    });
  });

  describe('prompt', () => {
    const implement = (): Json => claude({ hook_event_name: 'UserPromptSubmit', prompt: '/jidoka:implement 12' });

    it('adds the session id, the support level and the tiers for the skill prompt', () => {
      const result = run('prompt', implement());
      assert.equal(result.status, 0, result.stderr);
      const output = hookSpecific(result);
      assert.equal(output.hookEventName, 'UserPromptSubmit');
      const text = String(output.additionalContext);
      assert.match(text, /session id s1/);
      assert.match(text, /Support level 3/);
      assert.match(text, /fast → leave the model unset \(the session's model\)/);
      assert.match(text, /strong → leave the model unset \(the session's model\)/);
    });

    it('names the fast tier from the user settings', () => {
      writeSettings({ models: { 'claude-code': { fast: 'sonnet' } } });
      const text = String(hookSpecific(run('prompt', implement())).additionalContext);
      assert.match(text, /fast → pass model "sonnet"/);
      assert.match(text, /strong → leave the model unset/);
    });

    it('prefers the repo config over the user settings', () => {
      writeSettings({ models: { 'claude-code': { fast: 'sonnet' } } });
      editConfig((config) => {
        config.models = { 'claude-code': { fast: 'haiku' } };
      });
      const text = String(hookSpecific(run('prompt', implement())).additionalContext);
      assert.match(text, /fast → pass model "haiku"/);
      assert.doesNotMatch(text, /"sonnet"/);
    });

    it('adds the line while a slice is active', () => {
      box.newSlice();
      const text = String(hookSpecific(run('prompt', implement())).additionalContext);
      assert.match(text, /Support level 3/);
      assert.deepEqual(clockLines().map((line) => line.split('\t').slice(1)), [['resume', 'prompt']]);
    });

    it('prints nothing for another prompt', () => {
      const result = run('prompt', claude({ prompt: 'fix the header' }));
      assert.equal(result.status, 0);
      assert.equal(result.stdout, '');
    });
  });

  describe('stop', () => {
    function stop(extra: Json = {}, env: NodeJS.ProcessEnv = {}): Run {
      return run('stop', claude({ hook_event_name: 'Stop', ...extra }), env);
    }

    it('blocks a started slice that has not run the gate', () => {
      box.runningSlice();
      const result = stop();
      assert.equal(result.status, 0, result.stderr);
      const output = JSON.parse(result.stdout) as { decision: string; reason: string };
      assert.equal(output.decision, 'block');
      assert.match(output.reason, /jidoka check/);
    });

    it('prints nothing after a passing check', () => {
      box.runningSlice();
      box.changeTree('PASS');
      assert.equal(box.jidoka(['check']).status, 0);
      assert.equal(stop().stdout, '');
    });

    it('prints nothing while a subagent runs', () => {
      box.runningSlice();
      const tasks = [{ id: 't1', type: 'subagent', status: 'running', description: 'implement batch 1' }];
      assert.equal(stop({ background_tasks: tasks }).stdout, '');
      assert.match(read(box.sliceFile('wait.log')), /implement batch 1/);
    });

    it('does not count a background shell as a subagent', () => {
      box.runningSlice();
      const tasks = [{ id: 't1', type: 'shell', status: 'running', description: 'npm run dev' }];
      assert.equal((JSON.parse(stop({ background_tasks: tasks }).stdout) as Json).decision, 'block');
    });

    it('prints nothing for a session with no slice', () => {
      box.runningSlice();
      assert.equal(stop({ session_id: 'other' }).stdout, '');
      assert.equal(box.state(), 'running');
    });

    it('marks the slice blocked at the block cap and prints a system message', () => {
      box.runningSlice();
      const env = { CLAUDE_CODE_STOP_HOOK_BLOCK_CAP: '2' };
      assert.equal((JSON.parse(stop({}, env).stdout) as Json).decision, 'block');
      const second = JSON.parse(stop({}, env).stdout) as Json;
      assert.equal(second.decision, undefined);
      assert.match(String(second.systemMessage), /marked the slice blocked/);
      assert.equal(box.state(), 'blocked');
    });
  });

  describe('notify and tool', () => {
    it('logs the notification type as the start of a wait', () => {
      box.newSlice();
      const result = run('notify', claude({ hook_event_name: 'Notification', notification_type: 'permission_prompt' }));
      assert.equal(result.stdout, '');
      const events = clockLines().map((line) => line.split('\t').slice(1));
      assert.deepEqual(events, [['wait-start', 'permission_prompt']]);
    });

    it('logs a resume after a wait', () => {
      box.newSlice();
      run('notify', claude({ notification_type: 'permission_prompt' }));
      const result = run('tool', claude({ hook_event_name: 'PostToolUse', tool_name: 'Bash' }));
      assert.equal(result.stdout, '');
      const events = clockLines().map((line) => line.split('\t').slice(1));
      assert.deepEqual(events, [
        ['wait-start', 'permission_prompt'],
        ['resume', 'tool'],
      ]);
    });
  });

  describe('command', () => {
    function bash(command: string, session = Sandbox.SESSION): Run {
      return run('command', claude({ session_id: session, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }));
    }

    it('denies jidoka allow in both forms from a gated session, and logs it', () => {
      box.runningSlice();
      for (const command of [`cd ${box.worktree} && jidoka allow --config`, 'jidoka allow README.md']) {
        const result = bash(command);
        assert.equal(result.status, 0, result.stderr);
        const output = hookSpecific(result);
        assert.equal(output.hookEventName, 'PreToolUse');
        assert.equal(output.permissionDecision, 'deny');
        assert.match(String(output.permissionDecisionReason), /person's command/);
      }
      assert.equal(read(box.sliceFile('refused.log')).split('\n').filter(Boolean).length, 2);
    });

    it('lets a gated session run other commands, and quoted text that names allow', () => {
      box.runningSlice();
      for (const command of ['jidoka check', 'grep "jidoka allow" SKILL.md', 'git commit -m "say jidoka allow"']) {
        assert.equal(bash(command).stdout, '', command);
      }
    });

    it('lets a session outside any slice run jidoka allow', () => {
      box.runningSlice();
      assert.equal(bash('jidoka allow --config', 'other-session').stdout, '');
    });
  });

  describe('new-file', () => {
    const BIG = Array.from({ length: 10 }, (_, i) => `export const v${i} = ${i};`).join('\n');

    beforeEach(() => {
      editConfig((config) => {
        const guardrails = (config.guardrails ?? {}) as Json;
        config.guardrails = { ...guardrails, reminder: { lines: 3 } };
      });
    });

    function write_(path: string, content: string, tool = 'Write'): Run {
      return run(
        'new-file',
        claude({
          hook_event_name: 'PreToolUse',
          tool_name: tool,
          tool_input: { file_path: join(box.main, path), content },
        }),
      );
    }

    it('reminds of the prior-art rule for a big new file and never decides permission', () => {
      const result = write_(join('src', 'big.ts'), BIG);
      assert.equal(result.status, 0, result.stderr);
      const output = hookSpecific(result);
      assert.equal(output.hookEventName, 'PreToolUse');
      assert.match(String(output.additionalContext), /prior.art/i);
      assert.equal(output.permissionDecision, undefined);
      assert.doesNotMatch(result.stdout, /permissionDecision/);
    });

    it('prints nothing for a short file', () => {
      assert.equal(write_(join('src', 'small.ts'), 'export const a = 1;\n').stdout, '');
    });

    it('prints nothing for a file that exists', () => {
      write(join(box.main, 'src', 'big.ts'), 'old\n');
      assert.equal(write_(join('src', 'big.ts'), BIG).stdout, '');
    });

    it('prints nothing for a spec file', () => {
      assert.equal(write_(join('src', 'big.spec.ts'), BIG).stdout, '');
    });

    it('prints nothing for an Edit', () => {
      assert.equal(write_(join('src', 'big.ts'), BIG, 'Edit').stdout, '');
    });
  });

  describe('bad input', () => {
    it('prints nothing and exits 0 for input that is not JSON', () => {
      const result = run('stop', undefined, {}, 'not json');
      assert.equal(result.status, 0);
      assert.equal(result.stdout, '');
    });

    it('exits 1 for an unknown kind', () => {
      assert.equal(run('bogus', claude()).status, 1);
    });
  });

  describe('wiring', () => {
    type Entry = { matcher?: string; hooks: { type: string; command: string; timeout?: number }[] };
    const hooksFile = readJson(join(ADAPTER, 'hooks.json')) as { modules: string[]; hooks: Record<string, Entry[]> };

    const EVENTS: [string, string, string | undefined][] = [
      ['SessionStart', 'session-start', undefined],
      ['UserPromptSubmit', 'prompt', undefined],
      ['Stop', 'stop', undefined],
      ['Notification', 'notify', 'permission_prompt'],
      ['PreToolUse', 'new-file', 'Write'],
      ['PreToolUse', 'command', 'Bash'],
      ['PostToolUse', 'tool', undefined],
    ];

    for (const [event, kind, matcher] of EVENTS) {
      it(`${event} runs the adapter's ${kind} hook`, () => {
        const all = hooksFile.hooks[event] ?? [];
        const entries = all.length > 1 ? all.filter((entry) => entry.matcher === matcher) : all;
        const commands = entries.flatMap((entry) => entry.hooks.map((hook) => hook.command));
        assert.equal(commands.length, 1);
        assert.ok(commands[0]?.includes('${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/hook.ts'));
        assert.ok(commands[0]?.trim().endsWith(` ${kind}`));
        if (matcher) {
          assert.ok(entries[0]?.matcher?.includes(matcher));
        }
      });
    }

    it('gives the stop hook the time to wait for a slow gate', () => {
      const timeout = hooksFile.hooks.Stop?.[0]?.hooks[0]?.timeout ?? 0;
      assert.ok(timeout >= 900);
    });

    it('names a status module that exists', () => {
      assert.deepEqual(hooksFile.modules, ['./status.ts']);
      assert.equal(existsSync(join(ADAPTER, 'status.ts')), true);
    });

    it('the plugin manifest names the plugin and points at files that exist', () => {
      const manifest = readJson(join(PLUGIN, '.claude-plugin', 'plugin.json'));
      assert.equal(manifest.name, 'jidoka');
      for (const key of ['hooks', 'mcpServers']) {
        const target = manifest[key];
        assert.equal(typeof target, 'string');
        assert.equal(existsSync(join(PLUGIN, String(target))), true, `${key}: ${String(target)}`);
      }
    });

    it('the marketplace lists the plugin folder', () => {
      const market = readJson(join(REPO, '.claude-plugin', 'marketplace.json')) as {
        plugins: { name: string; source: string }[];
      };
      const entry = market.plugins.find((plugin) => plugin.name === 'jidoka');
      assert.ok(entry);
      assert.equal(realpathSync.native(join(REPO, entry.source)), realpathSync.native(PLUGIN));
    });

    it('the MCP config starts the browser server, which exists', () => {
      const config = readJson(join(ADAPTER, '.mcp.json')) as {
        mcpServers: Record<string, { args: string[] }>;
      };
      const args = Object.values(config.mcpServers).flatMap((server) => server.args);
      const script = args.find((arg) => arg.endsWith('src/browser.ts'));
      assert.ok(script);
      assert.equal(existsSync(join(PLUGIN, script.replace('${CLAUDE_PLUGIN_ROOT}/', ''))), true);
    });
  });
});
