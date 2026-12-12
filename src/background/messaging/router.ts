// Admission control for runtime messages (AGENTS §5.1): who sent it, is it a
// well-formed message, and may that context send this type. Pure functions,
// so they can be unit-tested without chrome.* APIs.
import { CONTENT_SCRIPT_ALLOWED, messageSchema, type Message, type MessageType } from '../../shared/messages';

export type SenderContext = 'extension_page' | 'content_script';

/** The fields of chrome.runtime.MessageSender this module reads. */
export interface SenderInfo {
  id?: string | undefined;
  origin?: string | undefined;
  url?: string | undefined;
  tab?: unknown;
}

export type Admission =
  | { ok: true; message: Message; context: SenderContext }
  | { ok: false; reason: 'foreign_sender' | 'invalid_message' | 'forbidden'; type: MessageType | null };

function originOf(sender: SenderInfo): string | null {
  if (sender.origin) return sender.origin;
  if (!sender.url) return null;
  try {
    const u = new URL(sender.url);
    // URL#origin is "null" for schemes the URL spec doesn't treat as special
    // in some runtimes (chrome-extension: in Node, for one), so build it.
    return u.origin !== 'null' ? u.origin : `${u.protocol}//${u.host}`;
  } catch {
    return null;
  }
}

/**
 * Classifies the sending context. Chrome fills MessageSender in the browser
 * process, so a page can't forge these fields.
 *
 * - Extension pages (profile page, future app/offscreen documents) have the
 *   extension's own origin, whether or not they live in a tab.
 * - Content scripts have a tab and the origin of the web page they run in.
 * - Anything else, including other extensions, is rejected.
 */
export function classifySender(sender: SenderInfo, runtimeId: string, extensionOrigin: string): SenderContext | null {
  if (sender.id !== runtimeId) return null;
  const origin = originOf(sender);
  if (origin === extensionOrigin) return 'extension_page';
  if (sender.tab && origin !== null) return 'content_script';
  return null;
}

/** Returns the message type if `raw` names a known one, for safe logging. */
function knownType(raw: unknown): MessageType | null {
  if (typeof raw !== 'object' || raw === null || !('type' in raw)) return null;
  const { type } = raw;
  const match = messageSchema.options.find((o) => o.shape.type.value === type);
  return match ? match.shape.type.value : null;
}

/**
 * Decides whether a message may be handled. On success, `message` is the
 * schema-parsed copy (unknown top-level fields stripped): pass that, not the
 * raw input, to handlers.
 */
export function admitMessage(raw: unknown, sender: SenderInfo, runtimeId: string, extensionOrigin: string): Admission {
  const type = knownType(raw);
  const context = classifySender(sender, runtimeId, extensionOrigin);
  if (context === null) return { ok: false, reason: 'foreign_sender', type };

  const parsed = messageSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: 'invalid_message', type };

  if (context === 'content_script' && !CONTENT_SCRIPT_ALLOWED.has(parsed.data.type)) {
    return { ok: false, reason: 'forbidden', type };
  }
  return { ok: true, message: parsed.data, context };
}

/** Error text returned to the caller. Never echoes the payload. */
export function rejectionError(reason: Exclude<Admission, { ok: true }>['reason']): string {
  switch (reason) {
    case 'foreign_sender':
      return 'Message rejected: unknown sender';
    case 'invalid_message':
      return 'Message rejected: unknown type or invalid payload';
    case 'forbidden':
      return 'Message rejected: not allowed from a web page';
  }
}

export interface ContentProfile {
  name: string;
  email: string;
  phone: string;
  location: string;
  linkedin: string;
  github: string;
  website: string;
  experience: { title: string; company: string }[];
  projects: { name: string; title: string }[];
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function records(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null) : [];
}

/**
 * The slice of the profile a content script may see: contact fields for
 * direct fill and the cover-letter header, and role/project names for the
 * custom-bullet target list. Resume text, summaries, descriptions, skills
 * and education stay in the service worker.
 */
export function contentProfile(profile: unknown): ContentProfile | null {
  if (typeof profile !== 'object' || profile === null) return null;
  const p = profile as Record<string, unknown>;
  return {
    name: str(p.name),
    email: str(p.email),
    phone: str(p.phone),
    location: str(p.location),
    linkedin: str(p.linkedin),
    github: str(p.github),
    website: str(p.website),
    experience: records(p.experience).map((e) => ({ title: str(e.title), company: str(e.company) })),
    projects: records(p.projects).map((e) => ({ name: str(e.name), title: str(e.title) })),
  };
}
