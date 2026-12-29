import PostalMime, { addressParser, type Email } from 'postal-mime';
import { TASK_TITLE_MAX } from '@shared/wire/rows';
import type { Task } from '@shared/types';
import { CommandError } from './domain/commands';
import type { WorkspaceClient } from './workspace/doBackend';

/**
 * Email capture: an email the owner sends or forwards to the private capture address becomes a task.
 * Setup, the sender check and the duplicate rules are explained in docs/worker/email-capture.md.
 */

export interface EmailCaptureEnv {
  /** Secret: the owner's own addresses, separated by commas. Capture is off while it is unset. */
  EMAIL_CAPTURE_SENDERS?: string;
  MAINTENANCE_READ_ONLY?: string;
}

/** The parts of Cloudflare's `ForwardableEmailMessage` that capture uses. */
export interface InboundEmail {
  readonly headers: Headers;
  readonly raw: ReadableStream<Uint8Array>;
  setReject(reason: string): void;
}

export type EmailCaptureOutcome = 'created' | 'redelivered' | 'duplicate' | 'refused' | 'failed';

/** Text parts come before attachments, so the start of a large message is enough, and it keeps parsing cheap. */
const READ_BYTES = 1024 * 1024;
/** Long emails are cut here: the notes link back to the whole message. */
export const BODY_MAX = 4_000;
/** Shorter subjects ("Hello") say too little to call another task the same email. */
const SUBJECT_MATCH_MIN = 8;
const AUTHENTICATOR = 'mx.cloudflare.net';
const FORWARD_PREFIX = /^\s*(?:fwd?|wg|tr)\s*:/i;
const ANY_PREFIX = /^\s*(?:re|aw|fwd?|wg|tr)\s*:\s*/i;

async function readStart(stream: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < limit) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  if (size >= limit) await reader.cancel().catch(() => undefined);
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.byteLength;
  }
  return all.subarray(0, limit);
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/**
 * Cloudflare's own `Authentication-Results`, or null when it can't be told apart. Cloudflare puts it first, above any the
 * sender wrote. `Headers.get` joins repeated headers into one text, where a sender's quotes could hide the join, so the
 * parsed message, which keeps them apart, says where the first one ends.
 */
export function ownResults(joined: string | null, inMessage: readonly string[]): string | null {
  if (joined === null) return null;
  const [first] = inMessage;
  if (first === undefined) return oneLine(joined);
  return oneLine(joined).startsWith(oneLine(first)) ? oneLine(first) : null;
}

/** Whether one `Authentication-Results` value is Cloudflare's and says that `fromDomain` passed DMARC. */
export function passedDmarc(results: string | null, fromDomain: string): boolean {
  if (results === null) return false;
  // Quoted strings and comments can hold text the sender chose, such as "; dmarc=pass". One left open is not readable.
  const plain = results.replace(/"(?:\\.|[^"\\])*"/g, '').replace(/\([^()]*\)/g, '').toLowerCase();
  if (/["()]/.test(plain)) return false;
  const [authenticator, ...parts] = plain.split(';').map(part => part.trim());
  if (authenticator?.split(/\s/)[0] !== AUTHENTICATOR) return false;
  const verdicts = parts.filter(part => /^dmarc\s*=/.test(part));
  if (verdicts.length !== 1 || !/^dmarc\s*=\s*pass(?:\s|$)/.test(verdicts[0]!)) return false;
  return /\bheader\.from\s*=\s*(\S+)/.exec(verdicts[0]!)?.[1] === fromDomain;
}

/** The refusal reason, or null when the message is really from one of the owner's addresses. */
function refusal(message: InboundEmail, email: Email, senders: readonly string[]): string | null {
  const values = (key: string) => email.headers.filter(header => header.key === key).map(header => header.value);
  // DMARC vouches for one From address, so a message with two could show one and be checked on the other.
  const from = values('from').flatMap(value => addressParser(value, { flatten: true }));
  if (from.length !== 1) return 'not exactly one From address';
  const address = from[0]!.address?.trim().toLowerCase();
  if (!address || !senders.includes(address)) return 'sender not on the list';
  const results = ownResults(message.headers.get('Authentication-Results'), values('authentication-results'));
  if (results === null) return 'no Authentication-Results from Cloudflare';
  if (!passedDmarc(results, address.slice(address.lastIndexOf('@') + 1))) return 'sender not authenticated';
  return null;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”' };

function codePoint(code: number, fallback: string): string {
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : fallback;
}

const HIDDEN = /^(?:style|script|title)$/;
const LINE_AFTER = /^\/(?:div|tr|ul|ol)$/;
const GAP_AFTER = /^\/(?:p|h[1-6]|table|blockquote)$/;

/**
 * Readable text for the rare email that has only an HTML part. One pass over tags rather than patterns over the whole
 * text, which somebody else's broken HTML could make take minutes.
 */
export function htmlToText(input: string): string {
  const html = input.replace(/\s+/g, ' ');
  // Letters beyond A to Z can change length in lower case, and the two texts must line up.
  const lower = html.replace(/[A-Z]+/g, letters => letters.toLowerCase());
  // What never closes hides nothing, and is looked for once.
  const unclosed = new Set<string>();
  const closing = (mark: string, from: number): number => {
    const end = unclosed.has(mark) ? -1 : lower.indexOf(mark, from);
    if (end < 0) unclosed.add(mark);
    return end;
  };
  const out: string[] = [];
  let link: { url: string; from: number } | null = null;
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf('<', at);
    out.push(html.slice(at, open < 0 ? undefined : open));
    if (open < 0) break;
    if (html.startsWith('<!--', open)) {
      const end = closing('-->', open + 4);
      at = end < 0 ? open + 4 : end + 3;
      continue;
    }
    const name = /^\/?[a-z][a-z0-9]*/.exec(lower.slice(open + 1, open + 20))?.[0];
    if (name === undefined && !/[!?/]/.test(html[open + 1] ?? '')) {
      out.push('<');
      at = open + 1;
      continue;
    }
    const close = html.indexOf('>', open);
    if (close < 0) break;
    at = close + 1;
    if (name === undefined) continue;
    if (HIDDEN.test(name)) {
      const end = closing(`</${name}`, at);
      if (end >= 0) at = end;
    } else if (name === 'a') {
      const url = /\bhref\s?=\s?["'](https?:[^"']+)["']/i.exec(html.slice(open, close))?.[1];
      link = url === undefined ? null : { url, from: out.length };
    } else if (name === '/a' && link !== null) {
      const label = out.slice(link.from).join('').trim();
      if (label === '') out.push(link.url);
      else if (label !== link.url) out.push(` (${link.url})`);
      link = null;
    } else if (name === 'li') out.push('\n- ');
    else if (name === 'br' || LINE_AFTER.test(name)) out.push('\n');
    else if (GAP_AFTER.test(name)) out.push('\n\n');
  }
  return out.join('').replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (whole, hex?: string, dec?: string, entity?: string) =>
    hex ? codePoint(parseInt(hex, 16), whole) : dec ? codePoint(parseInt(dec, 10), whole) : (ENTITIES[entity!.toLowerCase()] ?? whole));
}

function tidy(text: string): string {
  return text.replace(/\r\n?/g, '\n').split('\n').map(line => line.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Cuts at a word where it can, never through a surrogate pair. */
function shorten(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.search(/\s\S*$/);
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\ud800-\udbff]$/, '').trimEnd()}…`;
}

const bareId = (id: string | undefined): string | null => /<([^<>\s]+)>/.exec(id ?? '')?.[1] ?? null;

export interface CapturedEmail {
  title: string;
  /** The subject without "Fwd:" and "Re:"; empty when there was none. */
  subject: string;
  body: string;
  attachments: string[];
  /** Message-ID of the email the task is about: the forwarded one when the forward names it. */
  sourceId: string | null;
}

export function readEmail(email: Email): CapturedEmail {
  const rawSubject = (email.subject ?? '').replace(/\s+/g, ' ').trim();
  let subject = rawSubject;
  while (ANY_PREFIX.test(subject)) subject = subject.replace(ANY_PREFIX, '');
  subject = subject.trim();
  const body = tidy(email.text?.trim() ? email.text : htmlToText(email.html ?? ''));
  const firstLine = body.split('\n').find(line => line.trim() !== '')?.trim() ?? '';
  const forwarded = FORWARD_PREFIX.test(rawSubject) ? bareId(email.inReplyTo) : null;
  return {
    title: shorten(subject || firstLine || 'Email with no subject', TASK_TITLE_MAX),
    subject,
    body: shorten(body, BODY_MAX),
    attachments: email.attachments.filter(file => file.disposition === 'attachment').map(file => file.filename?.replace(/\s+/g, ' ').trim() || 'unnamed file'),
    sourceId: forwarded ?? bareId(email.messageId),
  };
}

/** Opens the email in Gmail by its Message-ID, which is also what marks the task as this email's. */
const gmailLink = (messageId: string): string => `https://mail.google.com/mail/u/0/#search/rfc822msgid:${encodeId(messageId)}`;
const encodeId = (messageId: string): string => encodeURIComponent(messageId).replace(/%40/g, '@').replace(/[()]/g, c => (c === '(' ? '%28' : '%29'));

function notesFor(mail: CapturedEmail, lookalike: Task | undefined): string {
  const source = mail.sourceId && mail.sourceId.length <= 500 ? mail.sourceId : null;
  return [
    lookalike ? `May already be on your list as “${lookalike.title}”.` : '',
    mail.body,
    mail.attachments.length > 0 ? `Attachments, still in the email: ${shorten(mail.attachments.join(', '), 500)}` : '',
    source ? `[Open the email in Gmail](${gmailLink(source)})` : '',
    // The link spells some ids differently, and a search for this one has to find the task.
    source && encodeId(source) !== source && !source.includes('`') ? `Message-ID: \`${source}\`` : '',
  ].filter(part => part !== '').join('\n\n');
}

async function openTasksWith(backend: WorkspaceClient, text: string): Promise<Task[]> {
  return ((await backend.callMcpTool('find', { entity: 'task', filter: { text }, limit: 200 })) as { items: Task[] }).items;
}

/** Whether the text holds this Message-ID itself, not a longer one that contains it. */
function names(text: string, messageId: string): boolean {
  return [messageId, encodeId(messageId)].some(id =>
    new RegExp(`(?<![\\w.%+@-])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w%+-]|[.@]\\w)`, 'i').test(text));
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Together a little longer than the 10 seconds after which a stuck rollback is called off. */
const ROLLBACK_TRIES = 6;
const ROLLBACK_RETRY_MS = 2_000;

async function capture(mail: CapturedEmail, identity: string, connect: () => WorkspaceClient): Promise<'created' | 'redelivered' | 'duplicate'> {
  // Mail can be delivered twice. The task's id comes from the message, so the second delivery finds the first one's
  // task, even one finished or deleted since.
  const id = `t_mail${identity.slice(0, 24)}`;
  let waits = 0;
  for (let attempt = 0; ; attempt++) {
    try {
      // A connection that failed stays broken, so each try makes its own.
      return await captureOnce(mail, id, `c_mail${identity.slice(0, 24)}`, connect());
    } catch (cause) {
      // Something else was written between the read and the write, or the workspace was restarting. Its id keeps a try
      // whose answer was lost from being filed again.
      const rollingBack = cause instanceof CommandError && cause.detail.code === 'rollback_in_progress';
      if (rollingBack && waits < ROLLBACK_TRIES) {
        waits++;
        attempt--; // Waiting does not use up a try.
        await new Promise(resolve => setTimeout(resolve, ROLLBACK_RETRY_MS));
        continue;
      }
      if (attempt >= 2 || (cause instanceof CommandError && cause.status !== 409)) throw cause;
    }
  }
}

async function captureOnce(mail: CapturedEmail, id: string, commandId: string, backend: WorkspaceClient): Promise<'created' | 'redelivered' | 'duplicate'> {
  const version = (await backend.callCommandTool('get_entity_version', { entity: 'task', id })) as { version: unknown; structuralRevision: number };
  if (version.version !== null) return 'redelivered';
  const source = mail.sourceId;
  if (source !== null) {
    for (const text of new Set([source, encodeId(source)])) {
      if ((await openTasksWith(backend, text)).some(task => names(`${task.title}\n${task.notes ?? ''}`, source))) return 'duplicate';
    }
  }
  const lookalike = mail.subject.length >= SUBJECT_MATCH_MIN ? (await openTasksWith(backend, mail.subject))[0] : undefined;
  await backend.callCommandTool('apply_changes', {
    contractVersion: 2,
    commandId,
    actor: 'user',
    reason: 'Captured from an email',
    commands: [{
      kind: 'task.create', id, expectedRevision: null, expectedStructuralRevision: version.structuralRevision,
      values: { title: mail.title, notes: notesFor(mail, lookalike) || null, kickoffNote: null, taskType: 'action', project: null },
    }],
  });
  return 'created';
}

/** Handles one email. Whatever is not filed is refused, so the owner gets a bounce instead of a silent loss. */
export async function handleInboundEmail(message: InboundEmail, env: EmailCaptureEnv, connect: () => WorkspaceClient): Promise<EmailCaptureOutcome> {
  const senders = (env.EMAIL_CAPTURE_SENDERS ?? '').split(',').map(sender => sender.trim().toLowerCase()).filter(sender => sender !== '');
  const refuse = (why: string): EmailCaptureOutcome => {
    console.warn(`email capture refused a message: ${why}`);
    message.setReject('This address does not accept your mail.');
    return 'refused';
  };
  if (senders.length === 0) return refuse('EMAIL_CAPTURE_SENDERS is not set');
  try {
    const raw = await readStart(message.raw, READ_BYTES);
    const email = await PostalMime.parse(raw);
    const why = refusal(message, email, senders);
    if (why !== null) return refuse(why);
    if (env.MAINTENANCE_READ_ONLY === 'true') {
      message.setReject('Alongside is read-only for maintenance. Send this again later.');
      return 'failed';
    }
    const outcome = await capture(readEmail(email), await sha256Hex(email.messageId ? new TextEncoder().encode(email.messageId) : raw), connect);
    console.log(`email capture: ${outcome}`);
    // It may carry a new note above the forwarded text, so it is not dropped without a word.
    if (outcome === 'duplicate') message.setReject('Not added: an open task in Alongside is already about this email.');
    return outcome;
  } catch (cause) {
    console.error('email capture failed', cause instanceof Error ? cause.message : String(cause));
    message.setReject('Alongside could not save this email. Send it again later.');
    return 'failed';
  }
}
