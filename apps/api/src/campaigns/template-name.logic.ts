import { greetingName } from './campaign-sender.service';

/**
 * The body parameters for a broadcast send: the contact's name when the template's body has exactly {{1}},
 * otherwise none. Templates with more numbered variables, or named ones like {{customer_name}}, are sent
 * without parameters, as before.
 */
export function nameComponentsFor(body: unknown, displayName?: string | null): any[] | undefined {
  const text = typeof body === 'string' ? body : '';
  const vars = new Set((text.match(/\{\{\s*(\d+)\s*\}\}/g) || []).map(v => v.replace(/\D/g, '')));
  if (vars.size !== 1 || !vars.has('1')) return undefined;
  return [{ type: 'body', parameters: [{ type: 'text', text: greetingName(displayName) }] }];
}
