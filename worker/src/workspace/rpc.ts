import type { FoundationErrorDetail } from '@shared/wire/planning';
import { DomainOperationError } from '../db';
import { CommandError } from '../domain/commands';
import type { AppError } from '../domain/errors';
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

export async function captureRpcJson<T>(fn: () => Promise<T> | T): Promise<string> {
  try {
    const value = await fn();
    return JSON.stringify({ ok: true, value } satisfies WorkspaceRpcEnvelope<T>);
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
    return JSON.stringify({ ok: false, error: rpcError } satisfies WorkspaceRpcEnvelope<never>);
  }
}

export function unwrapRpcJson<T>(raw: string): T {
  const envelope = JSON.parse(raw) as WorkspaceRpcEnvelope<T>;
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
