// Style lint for generated resume lines, cover letters and answers
// (AGENTS §7.2). Deterministic: a line with a banned phrase fails and is
// regenerated or dropped, like a line that fails the factuality check.

/** Phrases that read as machine-written or as empty praise. Whole words, case ignored. */
export const BANNED_PHRASES: readonly string[] = [
  'delve',
  'delves',
  'delving',
  'tapestry',
  'testament to',
  'thrilled to apply',
  'excited to apply',
  'thrilled to submit',
  'excited to submit',
  'passionate about leveraging',
  'fast-paced world',
  "in today's fast-paced",
  'ever-evolving landscape',
  'navigate the complexities',
  'leverage my skills',
  'synergy',
  'synergies',
  'rockstar',
  'ninja',
  'guru',
  'world-class',
  'best-in-class',
  'cutting-edge',
  'game-changer',
  'game-changing',
  'unparalleled',
  'second to none',
  'results-driven',
  'detail-oriented team player',
  'go-getter',
  'think outside the box',
  'hit the ground running',
  'proven track record of excellence',
  'i am confident that',
  'as an ai',
  'language model',
];

export interface LintIssue {
  phrase: string;
}

function phraseRe(p: string): RegExp {
  const body = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[\s-]+/g, '[\\s-]+').replace(/'/g, "['’]");
  return new RegExp(`(^|[^a-z0-9])${body}($|[^a-z0-9])`, 'i');
}

const COMPILED = BANNED_PHRASES.map((p) => [p, phraseRe(p)] as const);

export function lintText(text: string): LintIssue[] {
  return COMPILED.filter(([, re]) => re.test(text)).map(([phrase]) => ({ phrase }));
}
