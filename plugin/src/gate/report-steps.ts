import type { GateSpec } from '../config.ts';

export const REPORT_STEP = 'report written';
export const EVIDENCE_STEP = 'criteria evidence';

// The steps that a report-only run repeats. It knows the evidence step only from a list of steps:
// what a gate module registers under that name could be any check.
export function reportSteps(spec: GateSpec | undefined): string[] {
  if (!Array.isArray(spec) || !spec.some((step) => step.check === 'criteriaEvidence')) return [REPORT_STEP];
  const other = spec.some((step) => step.name === EVIDENCE_STEP && step.check !== 'criteriaEvidence');
  return other ? [REPORT_STEP] : [REPORT_STEP, EVIDENCE_STEP];
}
