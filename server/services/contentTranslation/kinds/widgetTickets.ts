/** The ticket form's own words: its title, the line under it, and what is said once a ticket was sent. */
import { getServiceClient } from '../../../supabase.js';
import { TICKET_LIMITS } from '../../../../shared/visitorTickets.js';
import { readTicketSettings } from '../../widget/tickets/settings.js';
import { registerContentKind } from '../registry.js';

registerContentKind({
  id: 'widget_ticket_form',
  screen: () => 'widget?tab=tickets',
  async list({ config, workspaceId, itemId }) {
    const { form } = await readTicketSettings(getServiceClient(config), workspaceId);
    return {
      texts: itemId ? [] : ([['title', 'label', 'ticketTitle'], ['intro', 'text', 'ticketIntro'], ['done', 'text', 'ticketDone']] as const)
        .flatMap(([field, format, key]) => (form[field]
          ? [{ itemId: '', field, source: form[field], max: TICKET_LIMITS[field], format, label: { key: `contentTranslation.fields.${key}` } }] : [])),
    };
  },
});
