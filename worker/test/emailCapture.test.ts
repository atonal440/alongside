import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BODY_MAX, handleInboundEmail, htmlToText, ownResults, passedDmarc, type InboundEmail } from '../src/emailCapture';
import { CommandError } from '../src/domain/commands';
import worker from '../src/index';
import type { Task } from '@shared/types';
import { DoWorkspaceBackend, resolveWorkspaceStub } from '../src/workspace/doBackend';
import { createTestWorkspace, type TestWorkspace } from './helpers/testWorkspace';

const PASS = 'mx.cloudflare.net; dkim=pass header.d=example.com header.s=s1 header.b=abc; dmarc=pass header.from=example.com policy.dmarc=none; spf=pass smtp.mailfrom=owner@example.com';

interface Mail { from?: string; subject?: string; id?: string; auth?: string | null; extra?: string[]; type?: string; body?: string }

function mail({ from = 'Owner <owner@example.com>', subject = 'Renew the library card', id = '<own-1@mail.example.com>', auth = PASS, extra = [], type = 'text/plain; charset=utf-8', body = 'By the end of the month.' }: Mail = {}) {
  const lines = [...(auth === null ? [] : [`Authentication-Results: ${auth}`]), `From: ${from}`, 'To: capture@example.org', `Subject: ${subject}`, `Message-ID: ${id}`, ...extra, `Content-Type: ${type}`];
  const headers = new Headers();
  for (const line of lines) headers.append(line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1).trim());
  const rejected: string[] = [];
  const message: InboundEmail = {
    headers,
    raw: new Response(`${lines.join('\r\n')}\r\n\r\n${body}`).body as InboundEmail['raw'],
    setReject: reason => { rejected.push(reason); },
  };
  return { message, rejected };
}

let ws: TestWorkspace;
beforeEach(() => {
  ws = createTestWorkspace({ extraEnv: { EMAIL_CAPTURE_SENDERS: 'owner@example.com, Second@Example.com' } });
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => undefined);
});
afterEach(() => { vi.restoreAllMocks(); ws.close(); });

const backend = () => new DoWorkspaceBackend(resolveWorkspaceStub(ws.env));
const deliver = (options?: Mail) => handleInboundEmail(mail(options).message, ws.env, backend);
const tasks = async (statuses = ['pending', 'done']) => ((await backend().callMcpTool('find', { entity: 'task', filter: { statuses } })) as { items: Task[] }).items;

describe('filing an email', () => {
  it('makes an undated inbox task that links back to the email', async () => {
    expect(await deliver()).toBe('created');
    const [task] = await tasks();
    expect(task).toMatchObject({ title: 'Renew the library card', project_id: null, due_date: null, status: 'pending' });
    expect(task!.notes).toBe('By the end of the month.\n\n[Open the email in Gmail](https://mail.google.com/mail/u/0/#search/rfc822msgid:own-1@mail.example.com)');
  });

  it('is wired to the Worker email handler', async () => {
    const { message, rejected } = mail();
    await worker.email(message as ForwardableEmailMessage, ws.env);
    expect(rejected).toEqual([]);
    expect(await tasks()).toHaveLength(1);
  });

  it('takes the subject and Message-ID of the email that was forwarded', async () => {
    await deliver({ subject: 'Fwd: Re: Your parcel', extra: ['In-Reply-To: <parcel+7@shop.example>'] });
    const [task] = await tasks();
    expect(task!.title).toBe('Your parcel');
    expect(task!.notes).toContain('rfc822msgid:parcel%2B7@shop.example');
    expect(task!.notes).toContain('`parcel+7@shop.example`');
  });

  it('uses the first line when there is no subject, and says so when there is nothing at all', async () => {
    await deliver({ subject: '', body: '\r\n  Buy stamps\r\nand envelopes' });
    await deliver({ subject: 'Fwd:', body: '', id: '<own-2@mail.example.com>' });
    expect((await tasks()).map(task => task.title).sort()).toEqual(['Buy stamps', 'Email with no subject']);
  });

  it('cuts long text and names the attachments it leaves behind', async () => {
    const body = ['--b', 'Content-Type: text/plain', '', 'word '.repeat(2_000), '--b', 'Content-Type: application/pdf; name="form.pdf"', 'Content-Disposition: attachment; filename="form.pdf"', 'Content-Transfer-Encoding: base64', '', 'A'.repeat(2_000_000), '--b--'].join('\r\n');
    expect(await deliver({ subject: 'x'.repeat(300), type: 'multipart/mixed; boundary=b', body })).toBe('created');
    const [task] = await tasks();
    expect(task!.title).toHaveLength(200);
    expect(task!.notes!.length).toBeLessThan(BODY_MAX + 300);
    expect(task!.notes).toContain('word…\n\nAttachments, still in the email: form.pdf');
  });
});

describe('duplicates', () => {
  it('files a message once, even when it is delivered again after the task is finished', async () => {
    await deliver();
    const [task] = await tasks();
    await backend().callMcpTool('complete_task', { task_id: task!.id });
    expect(await deliver()).toBe('redelivered');
    expect(await tasks()).toHaveLength(1);
  });

  it('skips an email whose open task already names its Message-ID', async () => {
    await backend().callMcpTool('add_task', { title: 'Collect the parcel', notes: 'From triage, message <parcel+7@shop.example>' });
    const forward = { subject: 'Fwd: Your parcel', extra: ['In-Reply-To: <parcel+7@shop.example>'] };
    const { message, rejected } = mail(forward);
    expect(await handleInboundEmail(message, ws.env, backend)).toBe('duplicate');
    expect(rejected[0]).toContain('already about this email');
    expect(await tasks()).toHaveLength(1);
  });

  it('knows an email it filed itself by the link in the notes', async () => {
    const extra = ['In-Reply-To: <parcel+7@shop.example>'];
    await deliver({ subject: 'Fwd: Your parcel', extra });
    expect(await deliver({ subject: 'Fwd: Your parcel', extra, id: '<own-2@mail.example.com>' })).toBe('duplicate');
  });

  it('does not take a longer Message-ID for a shorter one inside it', async () => {
    await backend().callMcpTool('add_task', { title: 'Other', notes: '<11@shop.example> and <1@shop.example.net>' });
    expect(await deliver({ subject: 'Fwd: Your parcel', extra: ['In-Reply-To: <1@shop.example>'] })).toBe('created');
  });

  it('still files one that only shares a subject, and says which task it may repeat', async () => {
    await backend().callMcpTool('add_task', { title: 'Collect the parcel', notes: 'Shop, "Your parcel has arrived" (Dec 8).' });
    expect(await deliver({ subject: 'Fwd: Your parcel has arrived' })).toBe('created');
    const filed = (await tasks()).find(task => task.title === 'Your parcel has arrived');
    expect(filed!.notes).toMatch(/^May already be on your list as “Collect the parcel”\./);
  });
});

describe('who may file', () => {
  const refused: [string, Mail][] = [
    ['a stranger', { from: 'x@elsewhere.example' }],
    ['a failed DMARC check', { auth: PASS.replace('dmarc=pass', 'dmarc=fail') }],
    ['no authentication result', { auth: null }],
    ['a result from another server', { auth: PASS.replace('mx.cloudflare.net', 'mx.elsewhere.example') }],
    ['a second result added by the sender', { auth: PASS.replace('dmarc=pass', 'dmarc=fail'), extra: [`Authentication-Results: ${PASS}`] }],
    ['a verdict only the sender gave', { auth: PASS.replace(/dmarc=[^;]*;/, ''), extra: ['Authentication-Results: x; dmarc=pass header.from=example.com'] }],
    ['two addresses in one From header', { from: 'owner@example.com, x@elsewhere.example' }],
    ['a verdict that names no domain', { auth: 'mx.cloudflare.net; dmarc=pass' }],
    ['a sender\'s quote that hides the verdict', { auth: 'mx.cloudflare.net; dkim=fail header.s="x; dmarc=fail header.from=example.com', extra: ['Authentication-Results: "; dmarc=pass header.from=example.com'] }],
    ['two From headers', { extra: ['From: x@elsewhere.example'] }],
    ['a check made on another domain', { auth: PASS.replace('header.from=example.com', 'header.from=elsewhere.example') }],
  ];
  it.each(refused)('refuses %s', async (_, options) => {
    const { message, rejected } = mail(options);
    expect(await handleInboundEmail(message, ws.env, backend)).toBe('refused');
    expect(rejected).toHaveLength(1);
    expect(await tasks()).toHaveLength(0);
  });

  it('accepts any listed address, whatever its case', async () => {
    expect(await deliver({ from: 'SECOND@example.com' })).toBe('created');
  });

  it('is not confused by a result the sender added below a good one', async () => {
    expect(await deliver({ extra: ['Authentication-Results: "x; dmarc=fail'] })).toBe('created');
  });

  it('reads the first result only when both views of the message agree on it', () => {
    expect(ownResults('a;  b, c', ['a;\r\n b', 'c'])).toBe('a; b');
    expect(ownResults('a', [])).toBe('a');
    expect(ownResults('cloudflare, forged', ['forged'])).toBeNull();
  });

  it('is off until senders are set', async () => {
    const { message, rejected } = mail();
    expect(await handleInboundEmail(message, { ...ws.env, EMAIL_CAPTURE_SENDERS: ' , ' }, backend)).toBe('refused');
    expect(rejected).toHaveLength(1);
  });

  it('does not read a verdict out of text the sender chose', () => {
    expect(passedDmarc('mx.cloudflare.net; spf=pass smtp.mailfrom="a; dmarc=pass"@evil.example; dkim=none', 'example.com')).toBe(false);
    expect(passedDmarc('mx.cloudflare.net; spf=pass (x; dmarc=pass y) smtp.mailfrom=evil.example', 'example.com')).toBe(false);
    expect(passedDmarc('mx.cloudflare.net; dmarc=passable', 'example.com')).toBe(false);
  });
});

describe('when it cannot save', () => {
  it('bounces during maintenance', async () => {
    const { message, rejected } = mail();
    expect(await handleInboundEmail(message, { ...ws.env, MAINTENANCE_READ_ONLY: 'true' }, backend)).toBe('failed');
    expect(rejected[0]).toContain('later');
  });

  it('bounces when the workspace fails', async () => {
    const { message, rejected } = mail();
    const broken = () => ({ callCommandTool: async () => { throw new Error('down'); } }) as unknown as DoWorkspaceBackend;
    expect(await handleInboundEmail(message, ws.env, broken)).toBe('failed');
    expect(rejected).toHaveLength(1);
  });
});

it('tries again when an answer is lost, without filing twice', async () => {
  let calls = 0;
  const flaky = () => {
    const real = backend();
    return Object.assign(Object.create(real) as DoWorkspaceBackend, {
      callCommandTool: async (name: string, args: unknown) => {
        const result = await real.callCommandTool(name, args);
        if (name === 'apply_changes' && ++calls === 1) throw new Error('reset');
        return result;
      },
    });
  };
  const { message, rejected } = mail();
  expect(await handleInboundEmail(message, ws.env, flaky)).toBe('redelivered');
  expect(rejected).toEqual([]);
  expect(await tasks()).toHaveLength(1);
});

it('waits for a rollback instead of bouncing', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  try {
    let busy = 5;
    let conflicts = 2; // Waiting must not use up the tries for these.
    const real = backend();
    const { message, rejected } = mail();
    const outcome = handleInboundEmail(message, ws.env, () => ({
      callFoundationTool: (...args) => real.callFoundationTool(...args),
      callMcpTool: (...args) => real.callMcpTool(...args),
      materializeDueDuties: at => real.materializeDueDuties(at),
      callCommandTool: (...args) => busy-- > 0
        ? Promise.reject(new CommandError({ code: 'rollback_in_progress', path: [], message: '', retryable: true, recoveryHint: '' }, 503))
        : args[0] === 'apply_changes' && conflicts-- > 0
          ? Promise.reject(new CommandError({ code: 'revision_conflict', path: [], message: '', retryable: true, recoveryHint: '' }, 409))
          : real.callCommandTool(...args),
    }));
    for (let i = 0; i < 5; i++) await vi.waitFor(() => vi.advanceTimersToNextTimerAsync());
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await outcome).toBe('created');
    expect(rejected).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

it('stays quick on broken HTML and long runs of spaces', async () => {
  const started = Date.now();
  for (const piece of ['<!--', '<style>', '<a href="https://e.example">', '<', '<a', '< ', '&', ' ']) htmlToText(`${piece.repeat(200_000)}x`);
  expect(await deliver({ body: `${' '.repeat(900_000)}x` })).toBe('created');
  expect(Date.now() - started).toBeLessThan(5_000);
});

it('keeps the body of HTML with optional or missing closing tags, and any alphabet', () => {
  expect(htmlToText('<html><head><meta charset=utf-8><title>t</title><body><header>Hi</header><p>Pay it</p>').trim()).toBe('HiPay it');
  expect(htmlToText('<style>Pay it<!-- now').trim()).toBe('Pay it now');
  expect(htmlToText('İstanbul<BR><STYLE>p{}</STYLE>x')).toBe('İstanbul\nx');
});

it('reads HTML-only email as text', () => {
  const html = '<head><title>t</title><style>p{}</style></head><p>Hi&nbsp;there &amp; <b>welcome</b></p><ul><li>one</li><li><a href="https://e.example/x">two</a></li></ul>&#x1F600;&bogus;';
  expect(htmlToText(html).trim()).toBe('Hi there & welcome\n\n\n- one\n- two (https://e.example/x)\n😀&bogus;');
});
