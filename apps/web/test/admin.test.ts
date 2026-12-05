import assert from 'node:assert/strict';
import test from 'node:test';
import {
  auditActionLabel,
  formatAdminName,
  isActiveTournamentStatus,
  tournamentStatusLabel,
} from '../src/lib/admin.ts';

test('admin: isActiveTournamentStatus matches the server live-table statuses', () => {
  for (const status of ['STARTING', 'IN_PROGRESS', 'PAUSED']) {
    assert.equal(isActiveTournamentStatus(status), true, status);
  }
  for (const status of ['DRAFT', 'REGISTRATION', 'CHECK_IN', 'COMPLETED', 'CANCELLED', '']) {
    assert.equal(isActiveTournamentStatus(status), false, status);
  }
});

test('admin: tournamentStatusLabel labels every status and passes unknown ones through', () => {
  assert.deepEqual(
    [
      'DRAFT',
      'REGISTRATION',
      'CHECK_IN',
      'STARTING',
      'IN_PROGRESS',
      'PAUSED',
      'COMPLETED',
      'CANCELLED',
    ].map(tournamentStatusLabel),
    [
      'Draft',
      'Registration open',
      'Check-in open',
      'Starting',
      'In progress',
      'Paused',
      'Completed',
      'Cancelled',
    ],
  );
  assert.equal(tournamentStatusLabel('WHATEVER'), 'WHATEVER');
});

test('admin: auditActionLabel labels known actions and passes unknown ones through', () => {
  assert.equal(auditActionLabel('user.disable'), 'User disabled');
  assert.equal(auditActionLabel('user.enable'), 'User enabled');
  assert.equal(auditActionLabel('tournament.create'), 'Tournament created');
  assert.equal(auditActionLabel('tournament.start'), 'Tournament started');
  assert.equal(auditActionLabel('tournament.begin'), 'Play began');
  assert.equal(auditActionLabel('tournament.pause'), 'Tournament paused');
  assert.equal(auditActionLabel('tournament.resume'), 'Tournament resumed');
  assert.equal(auditActionLabel('tournament.cancel'), 'Tournament cancelled');
  assert.equal(auditActionLabel('tournament.complete'), 'Tournament completed');
  assert.equal(auditActionLabel('chat.mute'), 'chat.mute');
});

test('admin: formatAdminName appends the nickname like the server display name', () => {
  assert.equal(formatAdminName('Alice', 'ali'), 'Alice (ali)');
  assert.equal(formatAdminName('Alice', null), 'Alice');
});
