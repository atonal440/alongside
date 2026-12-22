import type { ValidationError } from '@shared/parse';
import type { FoundationErrorDetail } from '@shared/wire/planning';

/** A refused command, in the shape callers receive it. */
export class CommandError extends Error {
  constructor(readonly detail: FoundationErrorDetail, readonly status: number = 409) { super(detail.message); }
}

export type AppError =
  | { kind: 'validation'; errors: ValidationError[] }
  | { kind: 'not_found'; entity: 'task' | 'project' | 'duty' | 'reminder' | 'filter' | 'tag' | 'link' | 'preference' | 'oauth_code'; id?: string }
  | { kind: 'conflict'; message: string }
  | { kind: 'invalid_transition'; message: string }
  | { kind: 'invariant_violation'; message: string }
  | { kind: 'capacity_exceeded'; requiredStatements: number; limit: number }
  | { kind: 'storage'; message: string; cause?: unknown };

export function validationErrorResult(errors: ValidationError[]): AppError {
  return { kind: 'validation', errors };
}

export function appErrorStatus(error: AppError): number {
  switch (error.kind) {
    case 'validation':
      return 400;
    case 'not_found':
      return 404;
    case 'conflict':
    case 'invalid_transition':
    case 'invariant_violation':
      return 409;
    case 'capacity_exceeded':
      return 413;
    case 'storage':
      return 500;
  }
}

export function appErrorMessage(error: AppError): string {
  switch (error.kind) {
    case 'validation':
      return error.errors.map(issue => issue.message).join('; ');
    case 'not_found':
      return error.id ? `${error.entity} not found: ${error.id}` : `${error.entity} not found`;
    case 'capacity_exceeded':
      return `Atomic plan requires ${error.requiredStatements} SQL statements; the limit is ${error.limit}.`;
    case 'conflict':
    case 'invalid_transition':
    case 'invariant_violation':
    case 'storage':
      return error.message;
  }
}

export class DomainOperationError extends Error {
  constructor(public readonly appError: AppError) {
    super(appErrorMessage(appError));
    this.name = 'DomainOperationError';
  }
}
