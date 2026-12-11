import { runDoctor } from '../doctor/doctor.ts';
import { formatRow } from '../doctor/rows.ts';
import { NAME } from '../name.ts';
import { parseOptions, say } from './common.ts';

export async function doctor(args: string[]): Promise<number> {
  const { values, set } = parseOptions(args, ['--base'], ['--skip-machine', '--database']);
  const result = await runDoctor(
    { cwd: process.cwd(), base: values.get('--base'), machine: !set.has('--skip-machine'), database: set.has('--database') },
    (row) => say(formatRow(row)),
  );
  if (set.has('--skip-machine')) {
    say('note    machine checks skipped (--skip-machine)');
  }
  if (result.waivers.length > 0) {
    say('');
    say('Waivers used:');
    for (const waiver of result.waivers) {
      say(`  ${waiver.item}: ${waiver.reason}`);
    }
  }
  say('');
  if (result.record) {
    say(`record: ${result.record}`);
  }
  if (!result.ready) {
    say(`doctor: not ready. Fix each MISS above, or waive it in the config with a reason, then run '${NAME} doctor' again`);
    return 1;
  }
  const count = result.waivers.length;
  say(count === 0 ? 'doctor: ready' : `doctor: ready, with ${count} ${count === 1 ? 'waiver' : 'waivers'}`);
  return 0;
}
