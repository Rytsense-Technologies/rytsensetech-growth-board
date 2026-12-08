/** Minimal in-memory stand-in for the supabase-js query builder (enough for agent tests). */
import { randomUUID } from 'node:crypto';

export function fakeDb(seed = {}) {
  const tables = Object.fromEntries(Object.entries(seed).map(([k, v]) => [k, v.map((r) => ({ ...r }))]));
  const table = (name) => (tables[name] ||= []);

  function builder(name) {
    const filters = [];
    let op = 'select';
    let payload = null;
    let limitN = null;
    let returning = false;
    let single = null;
    const q = {
      select() { if (op !== 'select') returning = true; return q; },
      insert(rows) { op = 'insert'; payload = [].concat(rows); return q; },
      upsert(rows) { op = 'insert'; payload = [].concat(rows); return q; },
      update(patch) { op = 'update'; payload = patch; return q; },
      delete() { op = 'delete'; return q; },
      eq(k, v) { filters.push((r) => r[k] === v); return q; },
      neq(k, v) { filters.push((r) => r[k] !== v); return q; },
      is(k, v) { filters.push((r) => (r[k] ?? null) === v); return q; },
      in(k, vs) { filters.push((r) => vs.includes(r[k])); return q; },
      gte() { return q; },
      not() { return q; },
      order() { return q; },
      limit(n) { limitN = n; return q; },
      single() { single = 'single'; return q; },
      maybeSingle() { single = 'maybe'; return q; },
      then(resolve, reject) { return Promise.resolve(run()).then(resolve, reject); },
    };
    function run() {
      const rows = table(name);
      let data;
      if (op === 'insert') {
        data = payload.map((r) => ({ id: r.id || randomUUID(), ...r }));
        rows.push(...data);
      } else {
        let hit = rows.filter((r) => filters.every((f) => f(r)));
        if (limitN != null) hit = hit.slice(0, limitN);
        if (op === 'update') hit.forEach((r) => Object.assign(r, payload));
        if (op === 'delete') tables[name] = rows.filter((r) => !hit.includes(r));
        data = hit.map((r) => ({ ...r }));
        if (op !== 'select' && !returning) data = null;
      }
      if (single) data = data && data.length ? data[0] : null;
      if (single === 'single' && !data) return { data: null, error: { message: 'no rows' } };
      return { data, error: null };
    }
    return q;
  }
  return { from: (name) => builder(name), rpc: async () => ({ data: null, error: null }), tables };
}
