import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseSchema } from '@shared/parse';
import {
  DutyRowSchema,
  ProjectRowSchema,
  TaskLinkRowSchema,
  TaskRowSchema,
} from '@shared/wire/rows';

interface FixtureCase {
  name: string;
  row: Record<string, unknown>;
}

interface WireRowParityFixture {
  valid: Record<'tasks' | 'projects' | 'duties' | 'links', FixtureCase[]>;
  invalid: Record<'tasks' | 'projects' | 'duties' | 'links', FixtureCase[]>;
}

const here = dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(
  readFileSync(resolve(here, '../../../shared/wire-row-parity-cases.json'), 'utf8'),
) as WireRowParityFixture;

const schemas = {
  tasks: TaskRowSchema,
  projects: ProjectRowSchema,
  duties: DutyRowSchema,
  links: TaskLinkRowSchema,
} as const;

describe('wire row parity fixture', () => {
  for (const key of ['tasks', 'projects', 'duties', 'links'] as const) {
    it(`accepts every valid ${key} case`, () => {
      for (const entry of fixture.valid[key]) {
        const parsed = parseSchema(schemas[key], entry.row);
        expect(parsed.ok, `${key} valid case failed: ${entry.name}`).toBe(true);
      }
    });

    it(`rejects every invalid ${key} case`, () => {
      for (const entry of fixture.invalid[key]) {
        const parsed = parseSchema(schemas[key], entry.row);
        expect(parsed.ok, `${key} invalid case unexpectedly passed: ${entry.name}`).toBe(false);
      }
    });
  }
});
