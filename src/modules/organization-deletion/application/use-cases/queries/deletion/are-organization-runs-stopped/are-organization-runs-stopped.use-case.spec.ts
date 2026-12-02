import { describe, expect, it } from 'vitest';

import { OrganizationDeletion } from '../../../../../domain/aggregates/deletion/organization-deletion.aggregate.js';
import { atelierNord, deletionMemory } from '../../../organization-deletion.fixture.js';
import { AreOrganizationRunsStopped } from './are-organization-runs-stopped.use-case.js';

const deletedAt = new Date('2027-01-01T10:00:05.000Z');

describe('AreOrganizationRunsStopped', () => {
  it('runs an organization no deletion event reached, in the tenant transaction', async () => {
    const memory = deletionMemory();

    await expect(
      new AreOrganizationRunsStopped(memory.work).execute({ organizationId: atelierNord }),
    ).resolves.toBe(false);
    expect(memory.transactions).toEqual(['tenant']);
  });

  it('stops the runs from a scheduling until a newer cancellation, and for good once deleted', async () => {
    const memory = deletionMemory();
    const query = new AreOrganizationRunsStopped(memory.work);
    const [, scheduled] = OrganizationDeletion.initial(atelierNord).schedule(
      1,
      new Date('2027-01-01T10:00:00.000Z'),
    );
    memory.states.set(atelierNord, scheduled.snapshot);
    await expect(query.execute({ organizationId: atelierNord })).resolves.toBe(true);

    const [, cancelled] = scheduled.cancel(2);
    memory.states.set(atelierNord, cancelled.snapshot);
    await expect(query.execute({ organizationId: atelierNord })).resolves.toBe(false);

    const [, deleted] = cancelled.delete(3, deletedAt);
    memory.states.set(atelierNord, deleted.finishErasure(deletedAt).snapshot);
    await expect(query.execute({ organizationId: atelierNord })).resolves.toBe(true);
  });
});
