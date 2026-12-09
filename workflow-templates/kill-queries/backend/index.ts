import { LookerBackendSDK } from '../../../looker_logging_sdk';

export interface WorkflowContext {
  sdk: LookerBackendSDK | any;
  userId: string;
  workflowId: string;
  parameters: {
    min_runtime_seconds?: number;
  };
}

export const handler = async (
  context: WorkflowContext,
  action: string,
  payload: any
): Promise<any> => {
  const sdk = context.sdk;
  const minRuntime = Number(context.parameters?.min_runtime_seconds || 600);

  if (action === 'kill_long_running') {
    console.log(`[Kill-Queries Backend] Fetching active queries running longer than ${minRuntime}s...`);
    const runningQueries = await sdk.ok(sdk.all_running_queries('id,query_task_id,runtime'));
    
    const longRunning = (runningQueries || []).filter((q: any) => (q.runtime || 0) >= minRuntime);
    const taskIds = longRunning
      .map((q: any) => q.query_task_id || q.id)
      .filter(Boolean);
    const killed: string[] = [];
    const errors: string[] = [];

    await runWithConcurrency(taskIds, 10, async (taskId: string) => {
      try {
        await sdk.ok(sdk.kill_query(taskId));
        killed.push(taskId);
      } catch (err: any) {
        console.error(`Failed to kill query task ${taskId}:`, err);
        errors.push(taskId);
      }
    });

    return {
      message: killed.length > 0 
        ? `Successfully terminated ${killed.length} query(s) running longer than ${minRuntime}s.` 
        : `No active queries found exceeding ${minRuntime}s runtime threshold.`,
      min_runtime_seconds: minRuntime,
      total_running: runningQueries?.length || 0,
      killed_count: killed.length,
      killed_tasks: killed,
      errors_count: errors.length
    };
  }

  throw new Error(`Unknown or unsupported action "${action}" for kill-queries workflow.`);
};

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  workerFn: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0) return;
  let index = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (index < items.length) {
      const current = items[index++];
      await workerFn(current);
    }
  });
  await Promise.all(workers);
}
