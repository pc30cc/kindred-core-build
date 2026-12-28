/** Hashes of the workspace's texts (docs/visitor-widget/P2D.md §3): of the exact stored string, nothing trimmed or normalised. */
import { createHash } from 'node:crypto';
import { contentLabelItemId, contentOptionField, contentUnitIdentity } from '../../../shared/contentTranslation.js';

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** What a translation remembers of the original it was made from. */
export const sourceHash = (source: string): string => sha256(source);

/** The item of a topic or an example question, which only its label names. */
export const labelItemId = (label: string): string => contentLabelItemId(sha256(label));

/** The field of a form option's label. */
export const optionField = (value: string): string => contentOptionField(sha256(value));

/** `content_translation_units.unit_hash`. */
export const unitHash = (unit: Parameters<typeof contentUnitIdentity>[0]): string => sha256(contentUnitIdentity(unit));
