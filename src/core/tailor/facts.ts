// Facts in a line of text, for the factuality verifier (AGENTS §7.1):
// numbers, years and named terms, normalized so "1,200", "1.2k" and "1200"
// compare equal and "40 percent" equals "40%".

/** Numbers in text, normalized to plain decimal strings ("1.2k" → "1200", "40%" → "40"). */
export function numbersIn(text: string): string[] {
  const out = new Set<string>();
  const re = /(?<![\w.])(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(k|m|mm|b|bn|million|billion|thousand)?(?![\w])/gi;
  for (const m of text.matchAll(re)) {
    const raw = (m[1] ?? '').replace(/,/g, '');
    let n = Number(raw);
    if (!Number.isFinite(n)) continue;
    const unit = (m[2] ?? '').toLowerCase();
    if (unit === 'k' || unit === 'thousand') n *= 1_000;
    else if (unit === 'm' || unit === 'mm' || unit === 'million') n *= 1_000_000;
    else if (unit === 'b' || unit === 'bn' || unit === 'billion') n *= 1_000_000_000;
    out.add(String(Math.round(n * 1000) / 1000));
  }
  // Number words that state a count ("three engineers") are numbers too.
  const words: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, dozen: 12, hundred: 100 };
  for (const m of text.toLowerCase().matchAll(/\b(two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|dozen|hundred)\b/g)) {
    const w = words[m[1] ?? ''];
    if (w !== undefined) out.add(String(w));
  }
  return [...out];
}

/** Lower-cased text with punctuation turned to spaces, padded, for whole-phrase search. */
export function searchable(text: string): string {
  return ` ${text
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9+#.]+/g, ' ')
    .replace(/\.(\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()} `;
}

/** True when `term` appears in `hay` (both through searchable()) as a whole phrase. */
export function hasTerm(hay: string, term: string): boolean {
  const t = searchable(term).trim();
  return t !== '' && hay.includes(` ${t} `);
}

const URL_OR_EMAIL = /\bhttps?:\/\/\S+|\bwww\.\S+|\b[\w.+-]+@[\w-]+\.[\w.-]+\b/gi;

/** URLs and email addresses in text, lower-cased and without trailing punctuation. */
export function linksIn(text: string): string[] {
  return [...text.matchAll(URL_OR_EMAIL)].map((m) => m[0].toLowerCase().replace(/[.,;:)]+$/, ''));
}

/** Phone-like digit runs (10+ digits). */
export function phonesIn(text: string): string[] {
  return [...text.matchAll(/\+?\d[\d\s().-]{8,}\d/g)].map((m) => m[0].replace(/\D/g, '')).filter((d) => d.length >= 10);
}

/**
 * Technologies, tools and credentials worth checking even when the job
 * doesn't name them: the usual places a model embellishes. Lower case.
 */
export const LEXICON: readonly string[] = [
  // languages
  // (Words that are also ordinary English, like Go, R, Swift or Spring, are left out; job terms still cover them.)
  'python', 'java', 'javascript', 'typescript', 'golang', 'rust', 'c++', 'c#', 'ruby', 'php', 'scala', 'kotlin', 'objective-c', 'matlab', 'perl', 'elixir', 'haskell', 'clojure', 'sql', 'bash',
  // frameworks and libraries
  'react', 'angular', 'vue', 'svelte', 'next.js', 'node.js', 'django', 'flask', 'fastapi', 'rails', 'spring boot', '.net', 'graphql', 'grpc', 'tensorflow', 'pytorch', 'keras', 'scikit-learn', 'pandas', 'numpy', 'spark', 'hadoop', 'airflow', 'dbt', 'kafka', 'flink',
  // data stores
  'postgres', 'postgresql', 'mysql', 'mongodb', 'redis', 'elasticsearch', 'cassandra', 'dynamodb', 'snowflake', 'bigquery', 'redshift', 'sqlite', 'oracle',
  // infrastructure
  'aws', 'gcp', 'azure', 'kubernetes', 'k8s', 'docker', 'terraform', 'ansible', 'helm', 'jenkins', 'github actions', 'circleci', 'linux', 'aws lambda', 'ec2', 's3', 'cloudformation', 'pulumi', 'istio', 'prometheus', 'grafana', 'datadog', 'splunk',
  // practices that are often claimed without basis
  'machine learning', 'deep learning', 'llm', 'llms', 'microservices', 'ci/cd', 'devops', 'sre', 'mlops', 'agile', 'scrum', 'kanban', 'tdd', 'hipaa', 'soc 2', 'pci', 'gdpr', 'fedramp',
  // credentials and clearances
  'pmp', 'cissp', 'cism', 'cisa', 'ccna', 'ccnp', 'cka', 'ckad', 'cpa', 'cfa', 'aws certified', 'certified', 'certification', 'security clearance', 'clearance', 'ts/sci', 'top secret', 'secret clearance',
  // degrees
  'phd', 'ph.d', 'doctorate', 'mba', 'master', 'masters', "master's", 'bachelor', 'bachelors', "bachelor's", 'b.s', 'm.s',
  // management scope
  'led a team', 'team lead', 'direct reports', 'hired', 'mentored',
];
