// Zod schema → the JSON Schema sent to providers, and model text → JSON.
//
// The wire schema is the strictest common subset of what the providers'
// constrained decoders accept (Anthropic output_config.format, OpenAI strict
// json_schema, Gemini responseJsonSchema, Cohere response_format.schema):
// - every object has additionalProperties: false and lists every property in
//   `required` (OpenAI strict, Cohere);
// - no length, range, count or pattern keywords (Anthropic and Cohere reject
//   or ignore them), no defaults, no $schema;
// - `type: [a, b]` becomes anyOf.
// The full Zod schema, with every constraint, still validates the response.
import { z } from 'zod';

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type JsonObject = { [k: string]: Json };

const DROP = new Set([
  '$schema', 'default', 'examples', 'title',
  'minLength', 'maxLength', 'pattern', 'format',
  'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf',
  'minItems', 'maxItems', 'uniqueItems', 'minProperties', 'maxProperties',
]);

const isObj = (v: Json | undefined): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

function strict(node: Json): Json {
  if (Array.isArray(node)) return node.map(strict);
  if (!isObj(node)) return node;
  const out: JsonObject = {};
  for (const [k, v] of Object.entries(node)) {
    if (DROP.has(k)) continue;
    out[k] = k === 'enum' || k === 'const' ? v : strict(v);
  }
  if (Array.isArray(out.type)) {
    const types = out.type;
    delete out.type;
    const rest = { ...out };
    return { anyOf: types.map((t) => strict({ ...rest, type: t })) };
  }
  if (out.type === 'object' && isObj(out.properties)) {
    out.required = Object.keys(out.properties);
    out.additionalProperties = false;
  }
  return out;
}

/** The provider-facing JSON Schema for a task's Zod schema. Top level must be an object. */
export function toWireSchema(schema: z.ZodType): JsonObject {
  const raw = z.toJSONSchema(schema, { io: 'output', target: 'draft-07', unrepresentable: 'any' }) as unknown as Json;
  const out = strict(raw);
  if (!isObj(out) || out.type !== 'object') throw new Error('LLM task schemas must have an object at the top level');
  return out;
}

/**
 * Parses the JSON object in a model reply. Accepts the bare object, one
 * fenced code block, or the outermost {...} span (models in prompt mode
 * sometimes add a sentence). The result is untrusted until schema-validated.
 */
export function parseModelJson(text: string): unknown {
  const t = text.trim();
  const candidates = [t];
  const fence = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(t);
  if (fence?.[1] !== undefined) candidates.push(fence[1].trim());
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start >= 0 && end > start) candidates.push(t.slice(start, end + 1));
  for (const c of candidates) {
    try {
      return JSON.parse(c) as unknown;
    } catch {
      // try the next candidate
    }
  }
  throw new SyntaxError('The reply contains no JSON object');
}

/** Issue paths only (never values), for the repair prompt and the log. */
export function issuePaths(error: z.ZodError, max = 8): string[] {
  return error.issues.slice(0, max).map((i) => `${i.path.length ? i.path.join('.') : '(root)'}: ${i.message}`);
}
