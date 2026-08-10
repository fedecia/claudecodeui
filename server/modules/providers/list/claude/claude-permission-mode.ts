type ClaudePermissionMode =
  | 'default'
  | 'auto'
  | 'acceptEdits'
  | 'bypassPermissions'
  | 'plan';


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
