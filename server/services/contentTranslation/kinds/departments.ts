/** The department names a visitor picks from, in the chat and the call widget. */
import { getServiceClient } from '../../../supabase.js';
import { registerContentKind } from '../registry.js';

registerContentKind({
  id: 'department',
  screen: () => 'settings/team-departments',
  async list({ config, workspaceId, itemId }) {
    let query = getServiceClient(config).from('workspace_departments').select('id, name').eq('workspace_id', workspaceId);
    if (itemId) query = query.eq('id', itemId);
    const { data, error } = await query.order('created_at').order('id');
    if (error) throw new Error(`reading departments: ${error.message}`);
    return {
      texts: ((data ?? []) as Array<{ id: string; name: string | null }>).filter((d) => d.name).map((d) => ({
        itemId: d.id, field: 'name', source: d.name!, max: 64, format: 'name' as const,
        label: { key: 'contentTranslation.fields.departmentName' },
      })),
    };
  },
});
