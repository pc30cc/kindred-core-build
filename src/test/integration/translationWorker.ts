/**
 * One backend that translates one text and says what came of it, as a process
 * of its own: src/test/integration/messageTranslationStore.pg.test.ts starts
 * two at once, and kills one between the model's answer and its storing.
 * Reads the database and the AI Runtime from the environment, like the server.
 *
 *   tsx translationWorker.ts '<TranslationWork as JSON>'
 */
import { loadConfig } from '../../../server/config.js';
import { translateOne } from '../../../server/services/translation/translate.js';
import { findTranslations, operationKeyOf } from '../../../server/services/translation/store.js';

const config = loadConfig();
const work = JSON.parse(process.argv[2]) as Parameters<typeof translateOne>[1];
const key = operationKeyOf(work);
const outcome = await translateOne(config, work, { prior: (await findTranslations(config, [key])).get(key), retry: false });
process.stdout.write(`\nRESULT ${JSON.stringify(outcome.kind === 'row' ? { worked: outcome.worked, status: outcome.row.status } : { kind: outcome.kind })}\n`, () => process.exit(0));
