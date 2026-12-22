import type {
  IsoDateTime,
  NonEmptyString,
  ProjectId,
  ProjectStatus,
  ValidationError,
} from '../parse';
import {
  parseIsoDateTime,
  parseNonEmpty,
  parseProjectId,
  parseProjectStatus,
} from '../parse';
import { err, ok, type Result } from '../result';
import type { Project } from '../types';

export interface ProjectDomain {
  id: ProjectId;
  title: NonEmptyString<200>;
  status: ProjectStatus;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

function withPath(path: string, errors: ValidationError[]): ValidationError[] {
  return errors.map(error => ({
    ...error,
    path: [path, ...error.path],
  }));
}

export function projectFromRow(row: Project): Result<ProjectDomain, ValidationError[]> {
  const errors: ValidationError[] = [];

  const id = parseProjectId(row.id);
  if (!id.ok) errors.push(...withPath('id', id.error));

  const title = parseNonEmpty(200, row.title);
  if (!title.ok) errors.push(...withPath('title', title.error));

  const status = parseProjectStatus(row.status);
  if (!status.ok) errors.push(...withPath('status', status.error));

  const createdAt = parseIsoDateTime(row.created_at);
  if (!createdAt.ok) errors.push(...withPath('created_at', createdAt.error));

  const updatedAt = parseIsoDateTime(row.updated_at);
  if (!updatedAt.ok) errors.push(...withPath('updated_at', updatedAt.error));

  if (
    !id.ok ||
    !title.ok ||
    !status.ok ||
    !createdAt.ok ||
    !updatedAt.ok ||
    errors.length > 0
  ) {
    return err(errors);
  }

  return ok({
    id: id.value,
    title: title.value,
    status: status.value,
    createdAt: createdAt.value,
    updatedAt: updatedAt.value,
  });
}
