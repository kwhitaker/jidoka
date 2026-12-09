// The steps of the implement skill. Nothing here imports Node, so a tool's status module can load
// it.
export const STEP_NAMES = [
  '',
  'Read the issue',
  'Choose the base',
  'Workspace',
  'Slice file',
  'Plan',
  'Start',
  'Tests',
  'Implement',
  'Reuse pass',
  'Check in the app',
  'Fresh review',
  'Report',
  'Stop',
];
export const LAST_STEP = STEP_NAMES.length - 1;
export const FIRST_SLICE_STEP = 4;
