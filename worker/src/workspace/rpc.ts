import type { FoundationErrorDetail } from '@shared/wire/planning';
import { CommandError } from '../domain/commands';
import { DomainOperationError, type AppError } from '../domain/errors';
import type { FoundationError } from '../domain/temporalFoundation';
import { FoundationInputError } from '../foundation';

export type WorkspaceRpcError =
  | { kind: 'command'; status: number; detail: FoundationErrorDetail }
  | { kind: 'foundation'; detail: FoundationError }
  | { kind: 'domain'; appError: AppError }
  | { kind: 'error'; message: string };

export type WorkspaceRpcEnvelope<T> =
  | { ok: true; value: T }
  | { ok: false; error: WorkspaceRpcError };

function sanitizeAppError(appError: AppError): AppError {
  if (appError.kind === 'storage' && appError.cause !== undefined) {
    return {
      kind: 'storage',
      message: appError.message,
      cause: appError.cause instanceof Error ? appError.cause.message : String(appError.cause),
    };
  }
  return appError;
}

/**
 * Captures domain/command/foundation errors across Cloudflare Workers RPC boundaries
 * using native structured clone instead of JSON stringify/parse on every call.
 */
export async function captureRpc<T>(fn: () => Promise<T> | T): Promise<WorkspaceRpcEnvelope<T>> {
  try {
    const value = await fn();
    return { ok: true, value };
  } catch (error) {
    let rpcError: WorkspaceRpcError;
    if (error instanceof CommandError) {
      rpcError = { kind: 'command', status: error.status, detail: error.detail };
    } else if (error instanceof FoundationInputError) {
      rpcError = { kind: 'foundation', detail: error.detail };
    } else if (error instanceof DomainOperationError) {
      rpcError = { kind: 'domain', appError: sanitizeAppError(error.appError) };
    } else {
      rpcError = { kind: 'error', message: error instanceof Error ? error.message : String(error) };
    }
    return { ok: false, error: rpcError };
  }
}

export function unwrapRpc<T>(envelope: WorkspaceRpcEnvelope<T>): T {
  if (envelope.ok) return envelope.value;
  switch (envelope.error.kind) {
    case 'command':
      throw new CommandError(envelope.error.detail, envelope.error.status);
    case 'foundation':
      throw new FoundationInputError(envelope.error.detail);
    case 'domain':
      throw new DomainOperationError(envelope.error.appError);
    case 'error':
      throw new Error(envelope.error.message);
  }
}
