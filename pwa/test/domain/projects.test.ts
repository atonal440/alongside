import { describe, expect, test } from 'vitest';
import { affectedBy, flattenTree, openCounts, parentChoices, pathTitle, projectTree } from '../../src/domain/projects';
import { makeLink, makeProject, makeTask } from '../helpers/fixtures';
import { dutyRow, reminderRow } from '../helpers/syncFixtures';
import type { Duty, Reminder } from '../../src/types';

const chain = ['p_1', 'p_2', 'p_3', 'p_4'].map((id, i) => makeProject({ id, title: id, parent_id: i === 0 ? null : `p_${i}` }));
const ids = (nodes: ReturnType<typeof flattenTree>) => nodes.map(n => `${'-'.repeat(n.depth)}${n.project.id}`);

test('the tree is in sibling order, and one whose parent is missing is at the top', () => {
  const projects = [
    makeProject({ id: 'p_b', created_at: '2026-02-01T00:00:00.000Z' }), makeProject({ id: 'p_a' }), makeProject({ id: 'p_first', position: 1 }),
    makeProject({ id: 'p_lost', parent_id: 'p_gone', position: 2 }), makeProject({ id: 'p_child', parent_id: 'p_a' }),
  ];
  expect(ids(flattenTree(projectTree(projects)))).toEqual(['p_first', 'p_lost', 'p_b', 'p_a', '-p_child']);
});

test('counts open tasks through every level', () => {
  const counts = openCounts(chain, [makeTask({ id: 't_a', project_id: 'p_4' }), makeTask({ id: 't_b', project_id: 'p_2' }), makeTask({ id: 't_c', project_id: 'p_1', status: 'done' }), makeTask({ id: 't_step', project_id: 'p_2', parent_id: 't_b' })]);
  expect(['p_1', 'p_2', 'p_3', 'p_4'].map(id => counts.get(id))).toEqual([2, 2, 1, 1]);
  expect(pathTitle(chain, 'p_3')).toBe('p_1 / p_2 / p_3');
});

describe('parentChoices', () => {
  const projects = [...chain, makeProject({ id: 'p_pair' }), makeProject({ id: 'p_kid', parent_id: 'p_pair' }), makeProject({ id: 'p_old', status: 'archived' }), makeProject({ id: 'p_in_old', parent_id: 'p_old' })];

  test('leaves out its own tree, archived ones, and places too deep for all of it', () => {
    expect(parentChoices(projects, 'p_pair').map(n => n.project.id)).toEqual(['p_1', 'p_2', 'p_3']);
    expect(parentChoices(projects, 'p_1').map(n => n.project.id)).toEqual(['p_pair']);
    expect(parentChoices(projects, null).map(n => n.project.id)).toEqual(['p_1', 'p_2', 'p_3', 'p_4', 'p_pair', 'p_kid']);
  });
});

test('says what archiving or deleting a project touches', () => {
  const at = (day: string) => JSON.stringify({ kind: 'at', at: `${day}T09:00:00Z` });
  const affected = affectedBy('p_1', 'delete', {
    projects: chain,
    tasks: [
      makeTask({ id: 't_in', project_id: 'p_2' }), makeTask({ id: 't_done', project_id: 'p_1', status: 'done' }),
      makeTask({ id: 't_out' }), makeTask({ id: 't_free' }), makeTask({ id: 't_also', project_id: 'p_1' }),
    ],
    links: [
      makeLink({ from_task_id: 't_in', to_task_id: 't_out' }), makeLink({ from_task_id: 't_also', to_task_id: 't_out' }),
      makeLink({ from_task_id: 't_in', to_task_id: 't_also' }), makeLink({ from_task_id: 't_done', to_task_id: 't_free' }),
    ],
    duties: [
      dutyRow('d_a', { project_id: 'p_3' }), dutyRow('d_b', { project_id: 'p_3', status: 'paused' }), dutyRow('d_c', { project_id: 'p_1', status: 'ended' }), dutyRow('d_d'),
    ] as unknown as Duty[],
    reminders: [
      reminderRow('r_next', { task_id: 't_in', trigger_json: at('2027-01-01') }), reminderRow('r_past', { task_id: 't_in', trigger_json: at('2025-01-01') }),
      reminderRow('r_else', { task_id: 't_out', trigger_json: at('2027-01-01') }),
    ] as unknown as Reminder[],
    planningZone: null,
  }, '2026-12-22T12:00:00Z');
  expect(affected).toEqual({ subprojects: 3, open: 2, tasks: 3, routines: 2, activeRoutines: 1, reminders: 1, waiting: 1 });
});
