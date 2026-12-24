/**
 * Why something failed, in the language shown now. The engine and main say it in English (they
 * know no language, and the console and the CLI print the same words); the sentences this app
 * wrote itself are translated here (i18n/reasons.ts), and anything else — a command's output, an
 * OS error, what JSON.parse says — is shown as it came.
 */
import { currentLanguage } from '../i18n';
import { reasonJa } from '../i18n/reasons';

/** Electron puts this before an error thrown in main. */
const REMOTE_PREFIX = /^Error invoking remote method '[^']*': (?:\w*Error: )?/;

export function reasonText(message: string): string {
  if (currentLanguage() !== 'ja') return message;
  return reasonJa(message.replace(REMOTE_PREFIX, '')) ?? message;
}

/** `reasonText` of whatever was thrown. */
export function errorText(err: unknown): string {
  return reasonText(err instanceof Error ? err.message : String(err));
}
