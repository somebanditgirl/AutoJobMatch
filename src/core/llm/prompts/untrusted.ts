// Delimiting untrusted text in prompts (AGENTS §5.4, layer 2). The body is
// wrapped in <tag>…</tag>. Inside it, any opening or closing tag of the same
// name, or of any other untrusted_* block (with any spacing or case), is
// broken with a zero-width space: text can't close its block early, and it
// can't forge another block's boundaries to pose as instructions or as a
// different kind of data.

const ZWSP = '\u200B';
/** Any untrusted_* tag; U+200B isn't whitespace to \s, so a broken tag stays broken. */
const ANY_UNTRUSTED = /<(\s*\/?\s*)(untrusted_\w*)/gi;

export function sanitizeForTag(body: string, tag: string): string {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`<(\\s*/?\\s*)(${escaped})\\b`, 'gi');
  return body.replace(re, `<${ZWSP}$1$2`);
}

export function wrapUntrusted(tag: string, body: string): string {
  const clean = sanitizeForTag(body, tag).replace(ANY_UNTRUSTED, `<${ZWSP}$1$2`);
  return `<${tag}>\n${clean}\n</${tag}>`;
}
