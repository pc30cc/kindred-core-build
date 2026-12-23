import { useCurrentWorkspace } from '@/hooks/useWorkspace';
import { Separator } from '@/components/ui/separator';
import { WorkspacePrivacyStorageCard } from '@/features/providers/WorkspacePrivacyStorageCard';
import { WorkspaceCallSettingsCard } from '@/features/providers/WorkspaceCallSettingsCard';
import { WorkspaceRolePermissionsCard } from '@/features/providers/WorkspaceRolePermissionsCard';
import { useWorkspaceRole } from '@/hooks/useWorkspaceRole';

// ─── Email Provider ─────────────────────────────────────────────
//
// There is no Email card here, and its absence is the rule rather than an
// omission. Email transport is platform infrastructure: one provider for the
// whole platform, configured by a platform admin in
// Super Admin → Providers → Communication → Email.
//
// A workspace-level card let a workspace admin put their own Resend key,
// SMTP credentials and From address in front of mail the platform sends on
// its own behalf — password resets, verification codes, invitations. The
// backend refuses `provider_type: "email"` on this route now too
// (server/routes/workspaceIntegrations.ts), so this is not a UI-only rule.

// ─── AI ─────────────────────────────────────────────────────────
//
// There is no AI card here either (2026-12-16): it wrote
// workspace_provider_settings, which the AI route resolver never read, and
// its GET handed the stored key back to the browser. The workspace's AI model
// is chosen on the AI section's Behavior page when the plan allows it
// (plan key ai_model_choice); providers and keys are the Super Admin's
// (Super Admin → Providers → AI).

// ─── Webhook ────────────────────────────────────────────────────
//
// There is no webhook card: nothing on the server sends a workspace's messages
// or offline leads to an address of its own, so its settings would promise a
// delivery that never comes. The card comes back with the delivery.

// ─── Main Page ───────────────────────────────────────────────────

export default function SettingsProvidersPage() {
  const workspace = useCurrentWorkspace();
  const { data: role } = useWorkspaceRole(workspace?.id);
  const isWorkspaceAdmin = role === 'owner' || role === 'admin';

  if (!workspace) return null;

  return (
    <div className="space-y-6 animate-fade-in">
      <div>
        <h1 className="text-2xl font-bold text-foreground">Provider Settings</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Connect your own storage for privacy exports. If you leave it empty, the default platform configuration will be used automatically.
        </p>
      </div>

      <div className="space-y-5">
        <WorkspacePrivacyStorageCard workspaceId={workspace.id} />
        {isWorkspaceAdmin && (
          <>
            <Separator className="my-2" />
            <div>
              <h2 className="text-lg font-semibold text-foreground">Voice & Video Channels</h2>
              <p className="text-xs text-muted-foreground mt-1">
                Workspace-level call channel toggles and per-role call permissions. Subject to platform-wide gates.
              </p>
            </div>
            <WorkspaceCallSettingsCard workspaceId={workspace.id} />
            <WorkspaceRolePermissionsCard workspaceId={workspace.id} />
          </>
        )}
      </div>
    </div>
  );
}
