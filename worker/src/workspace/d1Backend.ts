import type { IsoDateTime } from '@shared/parse';
import type { Task } from '@shared/types';
import { callCommandTool } from '../commands';
import type { DB } from '../db';
import type { MaterializeSummary } from '../duties';
import { callFoundationTool } from '../foundation';
import { callMcpToolOnDb } from '../mcp';
import type { WorkspaceBackend } from './backend';

export class D1WorkspaceBackend implements WorkspaceBackend {
  readonly kind = 'd1' as const;

  constructor(readonly db: DB) {}

  callFoundationTool(name: string, args: unknown, now?: string): Promise<unknown> {
    return callFoundationTool(name, args, this.db, now);
  }

  callCommandTool(
    name: string,
    args: unknown,
    options?: { source?: 'mcp' | 'rest'; readOnly?: boolean },
  ): Promise<unknown> {
    return callCommandTool(name, args, this.db, options);
  }

  callMcpTool(
    name: string,
    args: Record<string, unknown>,
    options?: { readOnly?: boolean },
  ): Promise<unknown> {
    return callMcpToolOnDb(name, args, this.db, options);
  }

  getUiFocusedTasks(): Promise<Task[]> {
    return this.db.listFocusedTasks();
  }

  completeUiTask(id: string): Promise<{ completed: Task; next?: Task } | null> {
    return this.db.completeTask(id);
  }

  materializeDueDuties(at?: IsoDateTime): Promise<MaterializeSummary> {
    return this.db.materializeDueDuties(at);
  }
}
