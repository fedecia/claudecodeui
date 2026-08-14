type ClaudePermissionMode =
  | 'default'
  | 'auto'
  | 'acceptEdits'
  | 'bypassPermissions'
  | 'plan';

type PlanExitPermissionDecision = {
  allow: boolean;
  permissionMode?: string;
};

type ActiveClaudeQuery = {
  setPermissionMode(mode: Exclude<ClaudePermissionMode, 'plan'>): Promise<void>;
};

const PLAN_EXIT_PERMISSION_MODES = new Set<Exclude<ClaudePermissionMode, 'plan'>>([
  'default',
  'auto',
  'acceptEdits',
  'bypassPermissions',
]);


/**
 * Used by the Claude runtime provider to distinguish an explicitly requested
 * managed-session mode from an omitted Web-session mode. An explicit
 * `default` is forwarded explicitly so neither the global CloudCLI setting nor
 * Claude Code's user-level defaultMode can replace managed structural
 * approvals. Omitted modes retain the global Web preference.
 */
export function resolveClaudePermissionMode(
  requestedMode: string | undefined,
  skipPermissions: boolean,
): ClaudePermissionMode | undefined {
  if (requestedMode !== undefined) {
    return requestedMode as ClaudePermissionMode;
  }
  return skipPermissions ? 'bypassPermissions' : undefined;
}

/**
 * Used by the Claude runtime provider to restore the mode selected before Plan
 * before the SDK resumes the approved ExitPlanMode tool. Restricting the mode
 * change to this structural approval prevents ordinary tool decisions from
 * widening the active query's permissions.
 */
export async function restorePermissionModeBeforePlanApproval({
  toolName,
  decision,
  query,
}: {
  toolName: string;
  decision: PlanExitPermissionDecision;
  query: ActiveClaudeQuery;
}): Promise<void> {
  if (toolName !== 'ExitPlanMode' || !decision.allow || decision.permissionMode === undefined) {
    return;
  }
  if (!PLAN_EXIT_PERMISSION_MODES.has(
    decision.permissionMode as Exclude<ClaudePermissionMode, 'plan'>,
  )) {
    throw new Error(`invalid plan-exit permission mode: ${decision.permissionMode}`);
  }
  await query.setPermissionMode(
    decision.permissionMode as Exclude<ClaudePermissionMode, 'plan'>,
  );
}
