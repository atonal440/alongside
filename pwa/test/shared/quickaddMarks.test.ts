import { describe, expect, it } from 'vitest';
import { readMarks } from '@shared/quickadd/marks';
import fixture from '@shared/quickadd/quickadd-mark-cases.json';

interface MarkCase { in: string; rest: string; project?: string; tags?: string[]; newTags?: string[]; priority?: string; estimate?: number }

describe('quick-add marks', () => {
  it.each(fixture.cases as MarkCase[])('$in', c => {
    expect(readMarks(c.in, fixture)).toEqual({
      projectId: c.project ?? null, tagIds: c.tags ?? [], newTags: c.newTags ?? [],
      priority: c.priority ?? null, estimateMinutes: c.estimate ?? null, rest: c.rest,
    });
  });
});
