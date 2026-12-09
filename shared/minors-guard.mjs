// Shared minors guard (pattern: minors-guard.json). Pure functions; callers decide when adult mode is on and call this on every
// piece of text that reaches a model: the idea, the prompt, the negative prompt, the user's extra context.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const cfg = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'minors-guard.json'), 'utf8'));
export const MESSAGE = cfg.message;
const re = new RegExp(cfg.pattern, cfg.flags);

/** { blocked, term } for the first minor-coded term in any of the texts. */
export function checkMinors(...texts) {
  for (const t of texts) {
    const m = typeof t === 'string' && t ? re.exec(t) : null;
    if (m) return { blocked: true, term: m[0] };
  }
  return { blocked: false, term: null };
}

export function assertNoMinors(...texts) {
  const r = checkMinors(...texts);
  if (r.blocked) throw new Error(MESSAGE);
}
