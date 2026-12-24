/**
 * A customer's message with its files, as Bot-API updates.
 *
 * An update holds one file of a kind (Telegram sends an album as one message
 * per picture), while Instagram and X put several in one message. The first
 * update is the message itself, with its text and first file; every further
 * file follows as an update of its own, named after the message, so a repeated
 * delivery finds each of them already there.
 */
export type SharedFile = { kind: string; url: string };

/** A message of the shared envelope: who wrote it and where, then its content. */
type BotMessage = { from: { id: string }; chat: { id: string }; [field: string]: unknown };

/** An update of the shared envelope, as the mappers write it. */
export type BotUpdate = {
  update_id: string;
  message?: BotMessage;
  callback_query?: Record<string, unknown>;
};

/** The file as the update carries it; Telegram's `photo` is a list of sizes. */
function fileField({ kind, url }: SharedFile): Record<string, unknown> {
  if (kind === 'photo') return { photo: [{ file_id: url, file_size: null }] };
  return { [kind]: { file_id: url, mime_type: null, file_name: null, file_size: null } };
}

export function updatesPerFile(input: {
  updateId: string;
  /** Who wrote, where and when: the same on every update. */
  message: BotMessage;
  text: string | null;
  files: SharedFile[];
}): BotUpdate[] {
  const [first, ...others] = input.files;
  if (!first && !input.text) return [];
  return [
    {
      update_id: input.updateId,
      message: { ...input.message, ...(input.text ? { text: input.text } : {}), ...(first ? fileField(first) : {}) },
    },
    ...others.map((file, index) => ({
      update_id: `${input.updateId}:${index + 1}`,
      message: { ...input.message, ...fileField(file) },
    })),
  ];
}
