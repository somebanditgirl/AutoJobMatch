// Delimiting untrusted text in prompts (AGENTS §5.4, layer 2). The body is
// wrapped in <tag>…</tag>; any opening or closing tag of the same name inside
// it (with any spacing or case) is broken with a zero-width space, so text
// can't close the block early and pose as instructions.

export function sanitizeForTag(body: string, tag: string): string {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`<(\\s*/?\\s*)(${escaped})\\b`, 'gi');
  return body.replace(re, '<\u200B$1$2');
}

export function wrapUntrusted(tag: string, body: string): string {
  return `<${tag}>\n${sanitizeForTag(body, tag)}\n</${tag}>`;
}
