/** Deterministic hashing for approval binding and draft revisions. */
import { createHash } from 'node:crypto';

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function fingerprint(value) {
  return createHash('sha256').update(stable(value)).digest('hex');
}

/** Revision hash of the publishable content of a draft. */
export function draftRevision(d) {
  return fingerprint({ title: d.title || '', slug: d.slug || '', meta: d.meta_description || '', body: d.body_md || '', schema: d.schema_jsonld || null });
}
