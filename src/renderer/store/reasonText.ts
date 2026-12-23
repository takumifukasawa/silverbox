/**
 * Why something failed, in the language shown now. The engine and main say it in English (they
 * know no language, and the console and the CLI print the same words); the sentences this app
 * wrote itself are translated here (`reasons` in i18n/notices.ts), and anything else — a command's
 * output, an OS error, a parser's message — is shown as it came.
 */
import { text } from '../i18n';

/** Electron puts this before an error thrown in main. */
const REMOTE_PREFIX = /^Error invoking remote method '[^']*': (?:\w*Error: )?/;

export function reasonText(message: string): string {
  const plain = message.replace(REMOTE_PREFIX, '');
  for (const [pattern, translated] of text('notices').reasons) {
    const match = pattern.exec(plain);
    if (match) return translated(...match.slice(1));
  }
  return message;
}

/** `reasonText` of whatever was thrown. */
export function errorText(err: unknown): string {
  return reasonText(err instanceof Error ? err.message : String(err));
}
