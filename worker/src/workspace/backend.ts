import type { IsoDateTime } from '@shared/parse';
import type { Task } from '@shared/types';
import type { MaterializeSummary } from '../duties';

export interface WorkspaceBackend {
  readonly kind: 'd1' | 'do';
  callFoundationTool(name: string, args: unknown, now?: string): Promise<unknown>;
  callCommandTool(name: string, args: unknown, options?: { source?: 'mcp' | 'rest'; readOnly?: boolean }): Promise<unknown>;
  callMcpTool(name: string, args: Record<string, unknown>, options?: { readOnly?: boolean }): Promise<unknown>;
  getUiFocusedTasks(): Promise<Task[]>;
  completeUiTask(id: string): Promise<{ completed: Task; next?: Task } | null>;
  materializeDueDuties(at?: IsoDateTime): Promise<MaterializeSummary>;
}

export function resolveStorageBackend(env: { STORAGE_BACKEND?: string }): 'd1' | 'do' {
  if (env.STORAGE_BACKEND === undefined || env.STORAGE_BACKEND === 'd1') return 'd1';
  if (env.STORAGE_BACKEND === 'do') return 'do';
  throw new Error(`Invalid STORAGE_BACKEND: "${env.STORAGE_BACKEND}". Expected "d1" or "do".`);
}

export function isWorkspaceBackend(value: unknown): value is WorkspaceBackend {
  return (
    value !== null &&
    typeof value === 'object' &&
    'kind' in value &&
    ((value as { kind?: unknown }).kind === 'd1' || (value as { kind?: unknown }).kind === 'do')
  );
}
