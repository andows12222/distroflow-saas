import assert from 'assert';
import { toSnake, convertToSnake } from './syncEngine';

// Basic tests that can be run with a test runner; also safe for tsc since no vitest types
(() => {
  // toSnake
  assert.strictEqual(toSnake('sessionDate'), 'session_date');
  assert.strictEqual(toSnake('remoteId'), 'remote_id');
  assert.strictEqual(toSnake('id'), 'id');

  // convertToSnake
  const input = {
    sessionDate: '2026-06-02',
    nestedField: { remoteId: 'abc', anotherOne: 1 },
    items: [{ productId: 1 }, { productId: 2 }],
  };
  const out = convertToSnake(input);
  assert.strictEqual(out.session_date, '2026-06-02');
  assert.strictEqual(out.nested_field.remote_id, 'abc');
  assert.ok(Array.isArray(out.items));
  assert.strictEqual(out.items[0].product_id, 1);
})();

export {};
