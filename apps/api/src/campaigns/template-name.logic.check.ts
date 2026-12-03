// Run with: npx tsx src/campaigns/template-name.logic.check.ts
import assert from 'node:assert/strict';
import { nameComponentsFor } from './template-name.logic';

const named = (body: string, name?: string | null) => nameComponentsFor(body, name)?.[0]?.parameters?.[0]?.text;

assert.equal(named('Hello {{1}}, see you at 4 PM', 'Kamlesh Singh'), 'Kamlesh Singh');
assert.equal(named('Hello {{1}}! Your class, {{1}}, starts soon', 'Shruti'), 'Shruti', '{{1}} twice is still one variable');
assert.equal(named('Hello {{1}}', '+91 82912 56578'), 'there', 'a phone number is never used as the name');
assert.equal(named('Hello {{1}}', null), 'there');
console.log('ok  {{1}} gets the contact name');

assert.equal(nameComponentsFor('Bigger and Better Only For You', 'Avdhut'), undefined);
assert.equal(nameComponentsFor('Hello {{1}}, code {{2}}', 'Avdhut'), undefined);
assert.equal(nameComponentsFor('Hello {{customer_name}}', 'Avdhut'), undefined);
assert.equal(nameComponentsFor(undefined, 'Avdhut'), undefined);
console.log('ok  no variables, several variables, named variables: no parameters');
