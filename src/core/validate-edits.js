import { GradeError } from './errors.js';

export function controlMap(controls) {
  if (!Array.isArray(controls)) throw new GradeError('ENGINE_PROTOCOL_ERROR', 'develop.controls did not return an array');
  const map = new Map();
  for (const c of controls) if (c && typeof c.id === 'string') map.set(c.id, c);
  return map;
}

function roundTo(value, decimals) {
  const d = Number.isInteger(decimals) && decimals >= 0 ? decimals : 4;
  const f = 10 ** d;
  return Math.round(value * f) / f;
}

/**
 * Validate EditOps against the engine's control catalog. Never silently clamps: out-of-range values
 * are rejected with VALUE_OUT_OF_RANGE (the engine itself would clamp, which hides model mistakes).
 */
export function planEdits(ops, controls) {
  if (!Array.isArray(ops) || ops.length === 0) throw new GradeError('TYPE_INVALID', 'ops must be a non-empty array of {control, value?|delta?}');
  if (ops.length > 32) throw new GradeError('TYPE_INVALID', 'at most 32 edits per call');
  const map = controlMap(controls);
  const seen = new Set();
  const plan = [];
  const values = {};
  for (const [i, op] of ops.entries()) {
    if (!op || typeof op !== 'object' || Array.isArray(op)) throw new GradeError('TYPE_INVALID', `ops[${i}] must be an object`);
    const extra = Object.keys(op).filter((k) => !['control', 'value', 'delta'].includes(k));
    if (extra.length) throw new GradeError('TYPE_INVALID', `ops[${i}] has unknown field(s): ${extra.join(', ')}`);
    if (typeof op.control !== 'string' || !op.control) throw new GradeError('TYPE_INVALID', `ops[${i}].control must be a control id string`);
    if (seen.has(op.control)) throw new GradeError('DUPLICATE_CONTROL', `control ${op.control} is edited more than once in one call`);
    seen.add(op.control);
    const hasValue = Object.prototype.hasOwnProperty.call(op, 'value');
    const hasDelta = Object.prototype.hasOwnProperty.call(op, 'delta');
    if (hasValue === hasDelta) throw new GradeError('TYPE_INVALID', `ops[${i}] (${op.control}) must give exactly one of value or delta`);
    const c = map.get(op.control);
    if (!c) {
      const near = [...map.keys()].filter((k) => k.includes(op.control.split('.').pop())).slice(0, 8);
      throw new GradeError('UNKNOWN_CONTROL', `unknown control "${op.control}"`, { remediation: near.length ? `Similar controls: ${near.join(', ')}. Use grade_catalog for the full list.` : 'Use grade_catalog for valid control ids.' });
    }
    const input = hasValue ? op.value : op.delta;
    if (typeof input !== 'number' || !Number.isFinite(input)) throw new GradeError('NON_FINITE_NUMBER', `ops[${i}].${hasValue ? 'value' : 'delta'} for ${op.control} must be a finite number`);
    const before = c.value;
    const raw = hasValue ? input : before + input;
    if (raw < c.min - 1e-9 || raw > c.max + 1e-9) {
      throw new GradeError('VALUE_OUT_OF_RANGE', `${op.control}: ${raw} is outside [${c.min}, ${c.max}]`, {
        remediation: hasDelta ? `Current value is ${before}; delta ${input} would land outside the allowed range. Choose a smaller delta or an explicit value within [${c.min}, ${c.max}].` : `Choose a value within [${c.min}, ${c.max}].`,
        details: { control: op.control, before, requested: raw, min: c.min, max: c.max },
      });
    }
    const after = Math.min(c.max, Math.max(c.min, roundTo(raw, c.decimals)));
    if (Object.is(after, before)) {
      // keep it in the plan as a no-op marker so the caller sees it
      plan.push({ control: op.control, before, after, noop: true });
      values[op.control] = after;
      continue;
    }
    plan.push({ control: op.control, before, after });
    values[op.control] = after;
  }
  return { plan, values };
}
