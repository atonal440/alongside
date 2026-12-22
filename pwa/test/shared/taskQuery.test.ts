import { describe, expect, test } from 'vitest';
import cases from '@shared/task-query-cases.json';
import { localParts } from '@shared/temporal';
import type { Timezone } from '@shared/parse';
import { parseTaskQuery, queryUsesDates, readStoredQuery, runTaskQuery, type QueryWorkspace } from '@shared/taskQuery';
import { makeLink, makeProject, makeTask, type FixtureOverrides } from '../helpers/fixtures';
import type { Project, Task, TaskLink } from '@shared/types';

const workspace = {
  tasks: cases.tasks.map(row => makeTask(row as FixtureOverrides<Task>)),
  projects: cases.projects.map(row => makeProject(row as FixtureOverrides<Project>)),
  links: cases.links.map(row => makeLink(row as FixtureOverrides<TaskLink>)),
  tags: cases.tags as unknown as QueryWorkspace['tags'],
};
const clock = { now: cases.now, dayOf: (instant: string) => localParts(Date.parse(instant), cases.timezone as Timezone).date };
const query = (fields: object) => {
  const parsed = parseTaskQuery({ version: 1, ...fields });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
  return parsed.value;
};

describe('shared task query cases', () => {
  test.each(cases.cases)('$name', ({ query: fields, finds, ...rest }) => {
    const { tasks, missing, needsEdit } = runTaskQuery(query(fields), workspace, clock);
    expect(tasks.map(task => task.id)).toEqual(finds);
    expect(missing).toEqual('missing' in rest ? rest.missing : { projects: [], tags: [] });
    expect(needsEdit).toBe('needsEdit' in rest);
  });

  test.each(cases.stored)('$json is $reads', ({ json, reads }) => {
    const read = readStoredQuery(json);
    expect(read.ok ? 'ok' : read.error).toBe(reads);
  });
});

test('only questions about today need a time zone', () => {
  expect(queryUsesDates(query({ show: ['ready'], when: ['none', 'has_deadline'] }))).toBe(false);
  expect(queryUsesDates(query({ when: ['none', 'later'] }))).toBe(true);
  expect(queryUsesDates(query({ show: ['due_soon'] }))).toBe(true);
});
