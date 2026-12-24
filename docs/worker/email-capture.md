# Email capture (`worker/src/emailCapture.ts`)

Send or forward an email to a private address and it becomes a task. It is for the email you have already decided to act
on, and needs no agent running. Each message makes one task, in the Inbox and without a date: the subject (without
"Fwd:" and "Re:") is the title, and the notes hold the text, up to 4,000 characters, the names of any attachments, and a
link that opens the email in Gmail. Attachments themselves are not kept, and dates in the text are not read.

## Setting it up

Receiving mail needs a domain that uses Cloudflare's DNS. Email Routing takes over the domain's MX records, so use one
that does not already receive mail elsewhere, or a subdomain if Email Routing offers it for yours. Keep both addresses
below out of the repository, which is public.

1. In the Cloudflare dashboard, turn on Email Routing for the domain.
2. In `worker/`, run `npx wrangler secret put EMAIL_CAPTURE_SENDERS` and enter your own addresses, separated by commas.
3. Add a routing rule from an address that is hard to guess, such as `tasks-` and some random letters, to the
   `alongside` Worker. Do not use the catch-all.
4. Send it an email. If it bounces, `npx wrangler tail` shows why.

Until `EMAIL_CAPTURE_SENDERS` is set, every message is refused.

## Who may file

A message is filed only when all of this holds:

- It has exactly one `From` address, and that address is in `EMAIL_CAPTURE_SENDERS`.
- Cloudflare's own `Authentication-Results` header says that address's domain passed DMARC. An address in `From` proves
  nothing without this. A domain that publishes no DMARC record cannot pass.

A sender can add a header that looks like Cloudflare's, so only the first, which Cloudflare writes, is read
(`ownResults`). A missing or unclear result is a refusal. If Cloudflare ever left its header out, a forged
one would come first; the unguessable address is what stands in the way then.

Forwarded text was written by somebody else. Agents that read tasks should treat it as content, not instructions.

## Not filing an email twice

- **Delivered twice:** the task's id is made from the message's `Message-ID`, so a second delivery changes nothing, even
  after the task is finished or deleted.
- **Already filed by an agent:** a forward names the original's `Message-ID` in `In-Reply-To`. If an open task's title or
  notes contain that id, nothing is filed and the email bounces with a line saying so, because it may carry a new note
  from you. An agent that puts the `Message-ID` in the notes, and searches for it with
  `find` before adding a task, avoids repeats in both directions.
- **Same subject only:** if an open task's title or notes contain the subject, the email is still filed, and its notes
  start by naming that task. A shared subject is not proof, and dropping an email you forwarded on purpose is worse than a
  repeat.

## When it fails

Anything not filed is refused, so you get a bounce rather than silence. That includes maintenance mode
(`MAINTENANCE_READ_ONLY`) and storage errors. Only the first 1 MiB of a message is read: the text comes before attachments.

## Trying it locally

With `npm run dev` running and `EMAIL_CAPTURE_SENDERS=owner@example.com` in `worker/.dev.vars`:

```sh
curl -X POST 'http://127.0.0.1:8787/cdn-cgi/handler/email?from=owner@example.com&to=tasks@example.org' --data-binary @- <<'EOF'
Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=example.com
From: owner@example.com
To: tasks@example.org
Subject: Renew the library card
Message-ID: <try-1@example.com>
Content-Type: text/plain

By the end of the month.
EOF
```
