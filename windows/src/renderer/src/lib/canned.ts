// Fills a saved reply's placeholders by the web's rules
// (src/components/canned-responses/interpolation.ts): the value, else the
// default (`{{contact.name|default:"there"}}`), else the placeholder is left out
// with the space it stood in: "Hi {{contact.name}}, thanks" reads "Hi, thanks".
// An unknown name stays as written, and the composer does not send a message
// that still holds one (`unresolvedPlaceholders`).

export interface CannedContext {
  contactName?: string | null
  contactEmail?: string | null
  workspaceName?: string | null
  agentName?: string | null
  agentEmail?: string | null
}

const NAMES = ['contact.name', 'contact.email', 'workspace.name', 'agent.name', 'agent.first_name', 'agent.email']

/** The web's VAR_RE. Group 1: the name, in any case; 2/3: the default, double- or single-quoted. */
const VAR_RE = /\{\{\s*([a-z_]+\.[a-z_]+)\s*(?:\|\s*(?:default|fallback)\s*:\s*(?:"([^"]*)"|'([^']*)')\s*)?\}\}/gi

/** Any placeholder in our three namespaces, whether or not it can be filled. */
const ANY_PLACEHOLDER_RE = /\{\{\s*(?:contact|workspace|agent)\.[^}]*\}\}/gi

/** Stands for a placeholder that was left out while the text around it is tidied. */
const GAP = '\u0000'

function value(name: string, c: CannedContext): string {
  const map: Record<string, string | null | undefined> = {
    // Older anonymous contacts carry the literal "Visitor" as a name (the
    // server's ANON_CONTACT_NAME): no name, as on the web.
    'contact.name': c.contactName?.trim().toLowerCase() === 'visitor' ? null : c.contactName,
    'contact.email': c.contactEmail,
    'workspace.name': c.workspaceName,
    'agent.name': c.agentName,
    'agent.first_name': c.agentName?.trim().split(' ')[0],
    'agent.email': c.agentEmail,
  }
  return map[name]?.trim() ?? ''
}

/** Before a comma or a full stop (the Persian ones too), between two words, at a line's start, at its end. */
function closeGaps(text: string): string {
  if (!text.includes(GAP)) return text
  return text
    .replace(new RegExp(`[ \\t]*${GAP}+[ \\t]*(?=[,.!?;:\\u060C\\u061B\\u061F)\\]])`, 'g'), '')
    .replace(new RegExp(`[ \\t]+${GAP}+[ \\t]+`, 'g'), ' ')
    .replace(new RegExp(`^[ \\t]*${GAP}+[ \\t]*`, 'gm'), '')
    .replace(new RegExp(`[ \\t]*${GAP}+[ \\t]*$`, 'gm'), '')
    .split(GAP)
    .join('')
}

export function interpolate(body: string, context: CannedContext): string {
  const filled = body.replace(VAR_RE, (whole, raw: string, double?: string, single?: string) => {
    const name = raw.toLowerCase()
    if (!NAMES.includes(name)) return whole
    const fallback = double ?? single ?? ''
    return value(name, context) || (fallback.trim() ? fallback : GAP)
  })
  return closeGaps(filled)
}

/** The placeholders still in an outgoing message: a typo, an unknown name, or one typed by hand. */
export function unresolvedPlaceholders(text: string): string[] {
  return Array.from(new Set(text.match(ANY_PLACEHOLDER_RE) ?? []))
}
