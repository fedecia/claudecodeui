type ClaudePermissionMode =
  | 'auto'
  | 'acceptEdits'
  | 'bypassPermissions'
  | 'plan';


/**
 * Used by the Claude runtime provider to distinguish an explicitly requested
 * managed-session mode from an omitted Web-session mode. An explicit
 * `default` restores the SDK's structural approval callback even when the
 * user's global CloudCLI settings skip permissions; omitted modes retain that
 * global Web preference.
 */
export function resolveClaudePermissionMode(
  requestedMode: string | undefined,
  skipPermissions: boolean,
): ClaudePermissionMode | undefined {
  if (requestedMode !== undefined) {
    return requestedMode === 'default'
      ? undefined
      : requestedMode as ClaudePermissionMode;
  }
  return skipPermissions ? 'bypassPermissions' : undefined;
}
