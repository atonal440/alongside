import type { SqlDriver } from './sqlDriver';

export interface OAuthClientRow {
  client_id: string;
  client_name: string;
  redirect_uris: string;
}

export interface OAuthCodeRow {
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  expires_at: number;
  scope: string;
}

export interface OAuthRefreshRow {
  client_id: string;
  family_id: string;
  scope: string;
  expires_at: number;
  used_at: number | null;
}

export interface OAuthAccessCheckRow {
  client_id: string;
  scope: string;
  dynamic_client: string | null;
}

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

const RECEIPT_RETENTION_MS = 30 * 24 * 3600 * 1000;
const AUDIT_RETENTION_MS = 90 * 24 * 3600 * 1000;
const AUDIT_MIN_KEEP = 500;
const SYNC_FEED_MAX_ROWS = 2000;
const FIRINGS_RETENTION_MS = 90 * 24 * 3600 * 1000;
const USED_REFRESH_RETENTION_MS = 7 * 24 * 3600 * 1000;

export function runOAuthOpSync(driver: SqlDriver, req: OAuthRpcRequest): unknown {
  switch (req.op) {
    case 'getClient':
      return driver.first<OAuthClientRow>(
        'SELECT client_id, client_name, redirect_uris FROM oauth_clients WHERE client_id = ?',
        req.clientId,
      );
    case 'registerClient':
      return driver.transactionSync(() => {
        const { clientId, name, redirectUrisJson, issuedAt, maxClients } = req.input;
        driver.run(
          'DELETE FROM oauth_clients WHERE client_id IN (SELECT client_id FROM oauth_clients WHERE client_id NOT IN (SELECT client_id FROM oauth_tokens) ORDER BY created_at, rowid LIMIT MAX(0, (SELECT COUNT(*) FROM oauth_clients) - ? + 1))',
          maxClients,
        );
        const count = driver.first<{ n: number }>('SELECT COUNT(*) AS n FROM oauth_clients')?.n ?? 0;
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
    case 'insertCode': {
      const { code, clientId, redirectUri, codeChallenge, expiresAt, scope } = req.input;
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
    case 'consumeCode':
      return driver.first<OAuthCodeRow>(
        'DELETE FROM oauth_codes WHERE code = ? RETURNING client_id, redirect_uri, code_challenge, expires_at, scope',
        req.code,
      );
    case 'issueTokens':
      return driver.transactionSync(() => {
        const { accessHash, refreshHash, clientId, familyId, scope, now, accessExpiresAt, refreshExpiresAt, claimHash } = req.input;
        if (claimHash !== undefined) {
          const claimed = driver.run(
            'UPDATE oauth_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL',
            now,
            claimHash,
          );
          if (claimed.rowsWritten !== 1) return false;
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
    case 'getRefreshToken':
      return driver.first<OAuthRefreshRow>(
        "SELECT client_id, family_id, scope, expires_at, used_at FROM oauth_tokens WHERE token_hash = ? AND kind = 'refresh'",
        req.tokenHash,
      );
    case 'revokeFamily':
      driver.run('DELETE FROM oauth_tokens WHERE family_id = ?', req.familyId);
      return null;
    case 'revokeToken':
      driver.run(
        'DELETE FROM oauth_tokens WHERE family_id IN (SELECT family_id FROM oauth_tokens WHERE token_hash = ? AND client_id = ?)',
        req.tokenHash,
        req.clientId,
      );
      return null;
    case 'checkAccessToken':
      return driver.first<OAuthAccessCheckRow>(
        "SELECT t.client_id, t.scope, c.client_id AS dynamic_client FROM oauth_tokens t LEFT JOIN oauth_clients c ON c.client_id = t.client_id WHERE t.token_hash = ? AND t.kind = 'access' AND t.expires_at > ?",
        req.tokenHash,
        req.now,
      );
    case 'purgeExpired':
      driver.transactionSync(() => {
        driver.run('DELETE FROM oauth_codes WHERE expires_at < ?', req.now);
        driver.run(
          'DELETE FROM oauth_tokens WHERE expires_at < ? OR (used_at IS NOT NULL AND used_at < ?)',
          req.now,
          req.now - req.usedRefreshRetentionMs,
        );
      });
      return null;
  }
}

export function createSqlOAuthStore(driver: SqlDriver): OAuthStore {
  return {
    getClient: async clientId => runOAuthOpSync(driver, { op: 'getClient', clientId }) as OAuthClientRow | null,
    registerClient: async input => runOAuthOpSync(driver, { op: 'registerClient', input }) as boolean,
    insertCode: async input => { runOAuthOpSync(driver, { op: 'insertCode', input }); },
    consumeCode: async code => runOAuthOpSync(driver, { op: 'consumeCode', code }) as OAuthCodeRow | null,
    issueTokens: async input => runOAuthOpSync(driver, { op: 'issueTokens', input }) as boolean,
    getRefreshToken: async tokenHash => runOAuthOpSync(driver, { op: 'getRefreshToken', tokenHash }) as OAuthRefreshRow | null,
    revokeFamily: async familyId => { runOAuthOpSync(driver, { op: 'revokeFamily', familyId }); },
    revokeToken: async (tokenHash, clientId) => { runOAuthOpSync(driver, { op: 'revokeToken', tokenHash, clientId }); },
    checkAccessToken: async (tokenHash, now) => runOAuthOpSync(driver, { op: 'checkAccessToken', tokenHash, now }) as OAuthAccessCheckRow | null,
    purgeExpired: async (now, usedRefreshRetentionMs) => { runOAuthOpSync(driver, { op: 'purgeExpired', now, usedRefreshRetentionMs }); },
  };
}

export function takeQuickAddQuotaSync(driver: SqlDriver, day: string, limit: number): { allowed: boolean; used: number } {
  return driver.transactionSync(() => {
    const stored = driver.first<{ day: string; used: number }>('SELECT day, used FROM quick_add_quota WHERE id = 1');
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
    const cutoff = driver.first<{ seq: number }>(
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
    const auditFloor = driver.first<{ created_at: string }>(
      'SELECT created_at FROM command_audit ORDER BY created_at DESC, command_id DESC LIMIT 1 OFFSET ?',
      AUDIT_MIN_KEEP,
    );
    const commandAudit = auditFloor === null
      ? 0
      : driver.run(
        'DELETE FROM command_audit WHERE created_at < ? AND created_at <= ?',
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

    // Retired Web Push deliveries still reference firings by foreign key; drop them first so the
    // firings delete (and with it this whole transaction) is not refused.
    driver.run(
      'DELETE FROM push_deliveries WHERE firing_id IN (SELECT id FROM reminder_firings WHERE created_at < ?)',
      firingsCutoff,
    );
    const reminderFirings = driver.run(
      'DELETE FROM reminder_firings WHERE created_at < ?',
      firingsCutoff,
    ).rowsWritten;

    return { oauthCodes, oauthTokens, syncFeed, commandAudit, commandReceipts, reminderFirings };
  });
}
