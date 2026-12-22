export class GradeError extends Error {
  constructor(code, message, { remediation, details } = {}) {
    super(message);
    this.name = 'GradeError';
    this.code = code;
    this.remediation = remediation;
    this.details = details;
  }
  toJSON() {
    return { code: this.code, message: this.message, remediation: this.remediation, details: this.details };
  }
}

export function formatError(error) {
  if (error instanceof GradeError) {
    const parts = [`${error.code}: ${error.message}`];
    if (error.remediation) parts.push(`Next: ${error.remediation}`);
    if (error.details !== undefined) {
      let detail;
      try { detail = JSON.stringify(error.details); } catch { detail = String(error.details); }
      if (detail && detail.length > 1200) detail = detail.slice(0, 1200) + '…';
      if (detail) parts.push(`Details: ${detail}`);
    }
    return parts.join(' ');
  }
  return error && error.message ? error.message : String(error);
}

export function assertFiniteNumber(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new GradeError('TYPE_INVALID', `${name} must be a finite number`, { details: { received: typeof value } });
  }
  return value;
}
