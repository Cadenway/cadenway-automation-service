import { describe, expect, it } from 'vitest';

import { OrganizationDeletion } from '../../../../../domain/aggregates/deletion/organization-deletion.aggregate.js';
import { atelierNord, deletionMemory } from '../../../organization-deletion.fixture.js';
import { ResumeOrganizationErasures } from './resume-organization-erasures.use-case.js';

const studioPivot = '019a5f40-2b6d-7e1a-8c3f-5d7e9a1b3c50';
const atelierSud = '019a5f40-2b6d-7e1a-8c3f-5d7e9a1b3c51';
const deletedAt = new Date('2026-11-01T10:00:00.000Z');
const now = new Date('2026-12-02T10:00:00.000Z');

describe('ResumeOrganizationErasures', () => {
  it('starts a new attempt of each due erasure, longest due first, and enqueues its job', async () => {
    const memory = deletionMemory();
    const [, failing] = OrganizationDeletion.initial(atelierNord).delete(2, deletedAt);
    const [, lost] = OrganizationDeletion.initial(studioPivot).delete(2, new Date('2026-11-02'));
    const [, erased] = OrganizationDeletion.initial(atelierSud).delete(2, deletedAt);
    memory.states.set(atelierNord, failing.startErasureAttempt(deletedAt).snapshot);
    memory.states.set(studioPivot, lost.snapshot);
    memory.states.set(atelierSud, erased.finishErasure(deletedAt).snapshot);

    await expect(new ResumeOrganizationErasures(memory.work, () => now).execute()).resolves.toEqual(
      { resumed: 2 },
    );

    expect(memory.erasures).toEqual([`${atelierNord}:2`, `${studioPivot}:1`]);
    expect(memory.states.get(atelierNord)).toMatchObject({
      erasureAttempts: 2,
      nextErasureAt: new Date('2026-12-02T10:10:00.000Z'),
    });
    expect(memory.states.get(atelierSud)?.erasureAttempts).toBe(0);
    expect(memory.transactions).toEqual(['system']);
  });

  it('leaves an erasure whose next attempt is not due yet', async () => {
    const memory = deletionMemory();
    const [, deleted] = OrganizationDeletion.initial(atelierNord).delete(2, deletedAt);
    memory.states.set(atelierNord, deleted.startErasureAttempt(new Date()).snapshot);

    await expect(new ResumeOrganizationErasures(memory.work, () => now).execute()).resolves.toEqual(
      { resumed: 0 },
    );
    expect(memory.erasures).toEqual([]);
  });
});
