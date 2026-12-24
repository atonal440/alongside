import * as v from 'valibot';
import { CountRowSchema, queryFirst } from './db';
import type { SqlDriver } from './sqlDriver';

export const OAuthClientRowSchema = v.strictObject({
  client_id: v.string(),
  client_name: v.string(),
  redirect_uris: v.string(),
});
export type OAuthClientRow = v.InferOutput<typeof OAuthClientRowSchema>;

export const OAuthCodeRowSchema = v.strictObject({
  client_id: v.string(),
  redirect_uri: v.string(),
  code_challenge: v.string(),
  expires_at: v.pipe(v.number(), v.safeInteger()),
  scope: v.string(),
});
export type OAuthCodeRow = v.InferOutput<typeof OAuthCodeRowSchema>;

export const OAuthRefreshRowSchema = v.strictObject({
  client_id: v.string(),
  family_id: v.string(),
  scope: v.string(),
  expires_at: v.pipe(v.number(), v.safeInteger()),
  used_at: v.nullable(v.pipe(v.number(), v.safeInteger())),
});
export type OAuthRefreshRow = v.InferOutput<typeof OAuthRefreshRowSchema>;

export const OAuthAccessCheckRowSchema = v.strictObject({
  client_id: v.string(),
  scope: v.string(),
  dynamic_client: v.nullable(v.string()),
});
export type OAuthAccessCheckRow = v.InferOutput<typeof OAuthAccessCheckRowSchema>;

const QuickAddQuotaRowSchema = v.strictObject({
  day: v.string(),
  used: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
});
const SeqRowSchema = v.strictObject({
  seq: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
});
const CreatedAtRowSchema = v.strictObject({
  created_at: v.string(),
});

export interface OAuthRegisterInput {
  clientId: string;
  name: string;
  redirectUrisJson: string;
  issuedAt: number;
  maxClients: number;
}

export interface OAuthInsertCodeInput {
  code: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  expiresAt: number;
  scope: string;
}

export interface OAuthIssueTokensInput {
  accessHash: string;
  refreshHash: string;
  clientId: string;
  familyId: string;
  scope: string;
  now: number;
  accessExpiresAt: number;
  refreshExpiresAt: number;
  claimHash?: string;
}

export interface OAuthStore {
  getClient(clientId: string): Promise<OAuthClientRow | null>;
  registerClient(input: OAuthRegisterInput): Promise<boolean>;
  insertCode(input: OAuthInsertCodeInput): Promise<void>;
  consumeCode(code: string): Promise<OAuthCodeRow | null>;
  issueTokens(input: OAuthIssueTokensInput): Promise<boolean>;
  getRefreshToken(tokenHash: string): Promise<OAuthRefreshRow | null>;
  revokeFamily(familyId: string): Promise<void>;
  revokeToken(tokenHash: string, clientId: string): Promise<void>;
  checkAccessToken(tokenHash: string, now: number): Promise<OAuthAccessCheckRow | null>;
  purgeExpired(now: number, usedRefreshRetentionMs: number): Promise<void>;
}

export type OAuthRpcRequest =
  | { op: 'getClient'; clientId: string }
  | { op: 'registerClient'; input: OAuthRegisterInput }
  | { op: 'insertCode'; input: OAuthInsertCodeInput }
  | { op: 'consumeCode'; code: string }
  | { op: 'issueTokens'; input: OAuthIssueTokensInput }
  | { op: 'getRefreshToken'; tokenHash: string }
  | { op: 'revokeFamily'; familyId: string }
  | { op: 'revokeToken'; tokenHash: string; clientId: string }
  | { op: 'checkAccessToken'; tokenHash: string; now: number }
  | { op: 'purgeExpired'; now: number; usedRefreshRetentionMs: number };

export interface OAuthRpcResultMap {
  getClient: OAuthClientRow | null;
  registerClient: boolean;
  insertCode: null;
  consumeCode: OAuthCodeRow | null;
  issueTokens: boolean;
  getRefreshToken: OAuthRefreshRow | null;
  revokeFamily: null;
  revokeToken: null;
  checkAccessToken: OAuthAccessCheckRow | null;
  purgeExpired: null;
}

const RECEIPT_RETENTION_MS = 30 * 24 * 3600 * 1000;
export const AUDIT_RETENTION_MS = 90 * 24 * 3600 * 1000;
const AUDIT_MIN_KEEP = 500;
const SYNC_FEED_MAX_ROWS = 2000;
const FIRINGS_RETENTION_MS = 90 * 24 * 3600 * 1000;
const USED_REFRESH_RETENTION_MS = 7 * 24 * 3600 * 1000;

function getClientSync(driver: SqlDriver, clientId: string): OAuthClientRow | null {
  return queryFirst(
    driver,
    OAuthClientRowSchema,
    'oauth_clients',
    'SELECT client_id, client_name, redirect_uris FROM oauth_clients WHERE client_id = ?',
    clientId,
  );
}

function registerClientSync(driver: SqlDriver, input: OAuthRegisterInput): boolean {
  return driver.transactionSync(() => {
    const { clientId, name, redirectUrisJson, issuedAt, maxClients } = input;
    driver.run(
      'DELETE FROM oauth_clients WHERE client_id IN (SELECT client_id FROM oauth_clients WHERE client_id NOT IN (SELECT client_id FROM oauth_tokens) ORDER BY created_at, rowid LIMIT MAX(0, (SELECT COUNT(*) FROM oauth_clients) - ? + 1))',
      maxClients,
    );
    const count = queryFirst(driver, CountRowSchema, 'oauth_clients:count', 'SELECT COUNT(*) AS n FROM oauth_clients')?.n ?? 0;
    if (count >= maxClients) return false;
    driver.run(
      'INSERT INTO oauth_clients (client_id, client_name, redirect_uris, created_at) VALUES (?, ?, ?, ?)',
      clientId,
      name,
      redirectUrisJson,
      issuedAt,
    );
    return true;
  });
}

function insertCodeSync(driver: SqlDriver, input: OAuthInsertCodeInput): null {
  const { code, clientId, redirectUri, codeChallenge, expiresAt, scope } = input;
  driver.run(
    'INSERT INTO oauth_codes (code, client_id, redirect_uri, code_challenge, expires_at, scope) VALUES (?, ?, ?, ?, ?, ?)',
    code,
    clientId,
    redirectUri,
    codeChallenge,
    expiresAt,
    scope,
  );
  return null;
}

function consumeCodeSync(driver: SqlDriver, code: string): OAuthCodeRow | null {
  return queryFirst(
    driver,
    OAuthCodeRowSchema,
    'oauth_codes',
    'DELETE FROM oauth_codes WHERE code = ? RETURNING client_id, redirect_uri, code_challenge, expires_at, scope',
    code,
  );
}

function issueTokensSync(driver: SqlDriver, input: OAuthIssueTokensInput): boolean {
  return driver.transactionSync(() => {
    const { accessHash, refreshHash, clientId, familyId, scope, now, accessExpiresAt, refreshExpiresAt, claimHash } = input;
    if (claimHash !== undefined) {
      const claimed = driver.run(
        'UPDATE oauth_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL',
        now,
        claimHash,
      );
      // rowsWritten also counts index and trigger writes on Durable Objects, so test for none.
      if (claimed.rowsWritten === 0) return false;
    }
    driver.run(
      'INSERT INTO oauth_tokens (token_hash, kind, client_id, scope, family_id, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
      accessHash,
      'access',
      clientId,
      scope,
      familyId,
      accessExpiresAt,
    );
    driver.run(
      'INSERT INTO oauth_tokens (token_hash, kind, client_id, scope, family_id, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
      refreshHash,
      'refresh',
      clientId,
      scope,
      familyId,
      refreshExpiresAt,
    );
    if (claimHash !== undefined) {
      driver.run(
        "DELETE FROM oauth_tokens WHERE family_id = ? AND kind = 'access' AND token_hash != ?",
        familyId,
        accessHash,
      );
    }
    return true;
  });
}

function getRefreshTokenSync(driver: SqlDriver, tokenHash: string): OAuthRefreshRow | null {
  return queryFirst(
    driver,
    OAuthRefreshRowSchema,
    'oauth_tokens:refresh',
    "SELECT client_id, family_id, scope, expires_at, used_at FROM oauth_tokens WHERE token_hash = ? AND kind = 'refresh'",
    tokenHash,
  );
}

function revokeFamilySync(driver: SqlDriver, familyId: string): null {
  driver.run('DELETE FROM oauth_tokens WHERE family_id = ?', familyId);
  return null;
}

function revokeTokenSync(driver: SqlDriver, tokenHash: string, clientId: string): null {
  driver.run(
    'DELETE FROM oauth_tokens WHERE family_id IN (SELECT family_id FROM oauth_tokens WHERE token_hash = ? AND client_id = ?)',
    tokenHash,
    clientId,
  );
  return null;
}

function checkAccessTokenSync(driver: SqlDriver, tokenHash: string, now: number): OAuthAccessCheckRow | null {
  return queryFirst(
    driver,
    OAuthAccessCheckRowSchema,
    'oauth_tokens:access',
    "SELECT t.client_id, t.scope, c.client_id AS dynamic_client FROM oauth_tokens t LEFT JOIN oauth_clients c ON c.client_id = t.client_id WHERE t.token_hash = ? AND t.kind = 'access' AND t.expires_at > ?",
    tokenHash,
    now,
  );
}

function purgeExpiredSync(driver: SqlDriver, now: number, usedRefreshRetentionMs: number): null {
  driver.transactionSync(() => {
    driver.run('DELETE FROM oauth_codes WHERE expires_at < ?', now);
    driver.run(
      'DELETE FROM oauth_tokens WHERE expires_at < ? OR (used_at IS NOT NULL AND used_at < ?)',
      now,
      now - usedRefreshRetentionMs,
    );
  });
  return null;
}

export function runOAuthOpSync(driver: SqlDriver, req: OAuthRpcRequest): OAuthRpcResultMap[OAuthRpcRequest['op']] {
  switch (req.op) {
    case 'getClient':
      return getClientSync(driver, req.clientId);
    case 'registerClient':
      return registerClientSync(driver, req.input);
    case 'insertCode':
      return insertCodeSync(driver, req.input);
    case 'consumeCode':
      return consumeCodeSync(driver, req.code);
    case 'issueTokens':
      return issueTokensSync(driver, req.input);
    case 'getRefreshToken':
      return getRefreshTokenSync(driver, req.tokenHash);
    case 'revokeFamily':
      return revokeFamilySync(driver, req.familyId);
    case 'revokeToken':
      return revokeTokenSync(driver, req.tokenHash, req.clientId);
    case 'checkAccessToken':
      return checkAccessTokenSync(driver, req.tokenHash, req.now);
    case 'purgeExpired':
      return purgeExpiredSync(driver, req.now, req.usedRefreshRetentionMs);
  }
}

export function createSqlOAuthStore(driver: SqlDriver): OAuthStore {
  return {
    getClient: async clientId => getClientSync(driver, clientId),
    registerClient: async input => registerClientSync(driver, input),
    insertCode: async input => { insertCodeSync(driver, input); },
    consumeCode: async code => consumeCodeSync(driver, code),
    issueTokens: async input => issueTokensSync(driver, input),
    getRefreshToken: async tokenHash => getRefreshTokenSync(driver, tokenHash),
    revokeFamily: async familyId => { revokeFamilySync(driver, familyId); },
    revokeToken: async (tokenHash, clientId) => { revokeTokenSync(driver, tokenHash, clientId); },
    checkAccessToken: async (tokenHash, now) => checkAccessTokenSync(driver, tokenHash, now),
    purgeExpired: async (now, usedRefreshRetentionMs) => { purgeExpiredSync(driver, now, usedRefreshRetentionMs); },
  };
}

export function takeQuickAddQuotaSync(driver: SqlDriver, day: string, limit: number): { allowed: boolean; used: number } {
  return driver.transactionSync(() => {
    const stored = queryFirst(driver, QuickAddQuotaRowSchema, 'quick_add_quota', 'SELECT day, used FROM quick_add_quota WHERE id = 1');
    const used = stored && stored.day === day ? stored.used : 0;
    if (used >= limit) return { allowed: false, used };
    const next = used + 1;
    driver.run(
      'INSERT INTO quick_add_quota (id, day, used) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET day = excluded.day, used = excluded.used',
      day,
      next,
    );
    return { allowed: true, used: next };
  });
}

export interface PruneSummary {
  oauthCodes: number;
  oauthTokens: number;
  syncFeed: number;
  commandAudit: number;
  commandReceipts: number;
  reminderFirings: number;
}

/**
 * Bounded housekeeping for append-only tables inside `WorkspaceDO`.
 * Advances `sync_metadata.retention_floor` whenever `sync_feed` rows are pruned
 * so stale client cursors cleanly receive `resync_required`.
 */
export function pruneRetentionSync(driver: SqlDriver, nowMs = Date.now()): PruneSummary {
  const receiptCutoff = new Date(nowMs - RECEIPT_RETENTION_MS).toISOString();
  const auditCutoff = new Date(nowMs - AUDIT_RETENTION_MS).toISOString();
  const firingsCutoff = new Date(nowMs - FIRINGS_RETENTION_MS).toISOString();

  return driver.transactionSync(() => {
    const oauthCodes = driver.run('DELETE FROM oauth_codes WHERE expires_at < ?', nowMs).rowsWritten;
    const oauthTokens = driver.run(
      'DELETE FROM oauth_tokens WHERE expires_at < ? OR (used_at IS NOT NULL AND used_at < ?)',
      nowMs,
      nowMs - USED_REFRESH_RETENTION_MS,
    ).rowsWritten;

    // Keep the newest SYNC_FEED_MAX_ROWS rows; bump retention_floor to the highest pruned seq.
    let syncFeed = 0;
    const cutoff = queryFirst(
      driver,
      SeqRowSchema,
      'sync_feed:cutoff',
      'SELECT seq FROM sync_feed ORDER BY seq DESC LIMIT 1 OFFSET ?',
      SYNC_FEED_MAX_ROWS,
    );
    if (cutoff !== null) {
      syncFeed = driver.run('DELETE FROM sync_feed WHERE seq <= ?', cutoff.seq).rowsWritten;
      if (syncFeed > 0) {
        driver.run(
          'UPDATE sync_metadata SET retention_floor = MAX(retention_floor, MIN(watermark, ?)) WHERE id = 1',
          cutoff.seq,
        );
      }
    }

    // Delete legacy change_feed rows if any remain from older workspaces so receipts can be pruned cleanly.
    driver.run('DELETE FROM change_feed WHERE created_at < ?', receiptCutoff);

    // Keep at least AUDIT_MIN_KEEP recent audit entries, pruning older ones past AUDIT_RETENTION_MS.
    const auditFloor = queryFirst(
      driver,
      CreatedAtRowSchema,
      'command_audit:floor',
      'SELECT created_at FROM command_audit ORDER BY created_at DESC, command_id DESC LIMIT 1 OFFSET ?',
      AUDIT_MIN_KEEP,
    );
    const commandAudit = auditFloor === null
      ? 0
      : driver.run(
        // Strictly older than the floor row, so entries sharing its timestamp (which may rank among the
        // newest AUDIT_MIN_KEEP) are never pruned.
        'DELETE FROM command_audit WHERE created_at < ? AND created_at < ?',
        auditCutoff,
        auditFloor.created_at,
      ).rowsWritten;

    // Prune receipts older than 30 days once no audit or change_feed row references them.
    const commandReceipts = driver.run(
      `DELETE FROM command_receipts
       WHERE created_at < ?
         AND command_id NOT IN (SELECT command_id FROM command_audit)
         AND command_id NOT IN (SELECT command_id FROM change_feed)`,
      receiptCutoff,
    ).rowsWritten;

    // A firing row is also what marks that time as handled, so it stays while its reminder can still fire.
    // Without it the dispatcher would record the same old firing again, as missed.
    const reminderFirings = driver.run(
      `DELETE FROM reminder_firings
       WHERE created_at < ?
         AND reminder_id NOT IN (SELECT id FROM reminders WHERE status IN ('active', 'paused'))`,
      firingsCutoff,
    ).rowsWritten;

    return { oauthCodes, oauthTokens, syncFeed, commandAudit, commandReceipts, reminderFirings };
  });
}
