// Keys for deciding whether two claims are the same fact. Deterministic and
// deliberately conservative: when unsure, two claims stay separate and the
// user merges them, rather than two different facts being collapsed.

function base(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[‐-―]/g, '-')
    .replace(/[^\p{L}\p{N}+#.\- ]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const COMPANY_SUFFIXES = /\b(inc|incorporated|llc|l\.l\.c|ltd|limited|corp|corporation|co|company|gmbh|plc|ag|sa|bv|pty|pvt)\.?$/;

export function normalizeCompany(s: string): string {
  let out = base(s).replace(/[.,]+$/g, '');
  // Strip legal suffixes, possibly stacked ("Acme Co. Ltd").
  for (let i = 0; i < 3; i++) {
    const next = out.replace(COMPANY_SUFFIXES, '').replace(/[\s.,-]+$/g, '').trim();
    if (next === out || next === '') break;
    out = next;
  }
  return out.replace(/\./g, '');
}

const TITLE_WORDS: Record<string, string> = {
  sr: 'senior',
  jr: 'junior',
  mgr: 'manager',
  eng: 'engineer',
  engr: 'engineer',
  dev: 'developer',
  swe: 'software engineer',
  vp: 'vice president',
};

export function normalizeTitle(s: string): string {
  return base(s)
    .replace(/\./g, ' ')
    .split(/[\s-]+/)
    .filter(Boolean)
    .map((w) => TITLE_WORDS[w] ?? w)
    .join(' ');
}

// Spellings of the same skill. Only true synonyms: "React" and "React
// Native" are different skills and stay apart.
const SKILL_ALIASES: Record<string, string> = {
  js: 'javascript',
  ecmascript: 'javascript',
  ts: 'typescript',
  golang: 'go',
  k8s: 'kubernetes',
  postgres: 'postgresql',
  psql: 'postgresql',
  'node': 'node.js',
  nodejs: 'node.js',
  'node js': 'node.js',
  reactjs: 'react',
  'react.js': 'react',
  'vue.js': 'vue',
  vuejs: 'vue',
  'next.js': 'nextjs',
  'next js': 'nextjs',
  'c sharp': 'c#',
  csharp: 'c#',
  cpp: 'c++',
  'amazon web services': 'aws',
  'google cloud platform': 'gcp',
  'google cloud': 'gcp',
  'ms sql': 'sql server',
  mssql: 'sql server',
  'microsoft sql server': 'sql server',
};

export function normalizeSkill(s: string): string {
  const key = base(s).replace(/\.$/, '');
  return SKILL_ALIASES[key] ?? key;
}

/** For free text (achievements, school names, degrees, project and credential names). */
export function normalizeText(s: string): string {
  return base(s).replace(/[.\s]+$/g, '');
}
