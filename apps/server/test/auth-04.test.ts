import assert from 'node:assert/strict';
import test from 'node:test';
import { isWhitelisted, parseAllowedEmails } from '../src/auth.ts';

// AUTH-04 acceptance: an `AUTH_ALLOWED_EMAILS` entry starting with `@`
// is a domain rule — it allows any email at that domain, while plain
// entries still require an exact match.

test('AUTH-04: @domain entry allows any email at that domain', () => {
  const allowed = parseAllowedEmails('alice@company.com,@airdata.com.vn');
  assert.equal(isWhitelisted('kiennd@airdata.com.vn', allowed), true);
  assert.equal(isWhitelisted('anyone@airdata.com.vn', allowed), true);
  assert.equal(isWhitelisted('KIENND@AIRDATA.COM.VN', allowed), true);
  assert.equal(isWhitelisted('alice@company.com', allowed), true);
  assert.equal(isWhitelisted('bob@company.com', allowed), false);
  assert.equal(isWhitelisted('mallory@other.com', allowed), false);
});

test('AUTH-04: domain rule does not match a lookalike domain', () => {
  const allowed = parseAllowedEmails('@airdata.com.vn');
  assert.equal(isWhitelisted('x@notairdata.com.vn', allowed), false);
  assert.equal(isWhitelisted('x@airdata.com.vn.evil.com', allowed), false);
  assert.equal(isWhitelisted('x@sub.airdata.com.vn', allowed), false);
});

test('AUTH-04: exact entries still work with no domain rule present', () => {
  const allowed = parseAllowedEmails('alice@company.com,bob@company.com');
  assert.equal(isWhitelisted('alice@company.com', allowed), true);
  assert.equal(isWhitelisted('carol@company.com', allowed), false);
});
