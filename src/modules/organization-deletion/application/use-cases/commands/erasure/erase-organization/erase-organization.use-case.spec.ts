import { describe, expect, it, vi } from 'vitest';

import { OrganizationDeletion } from '../../../../../domain/aggregates/deletion/organization-deletion.aggregate.js';
import type { OrganizationErasureBatch } from '../../../../models/erasure/organization-erasure-batch.model.js';
import type { OrganizationDataEraser } from '../../../../ports/outbound/persistence/erasure/organization-data-eraser.port.js';
import { atelierNord, deletionMemory } from '../../../organization-deletion.fixture.js';
import { EraseOrganization } from './erase-organization.use-case.js';

const deletedAt = new Date('2027-01-01T10:00:05.000Z');
const erasedAt = new Date('2027-01-01T10:00:30.000Z');

function eraser(batches: readonly OrganizationErasureBatch[]) {
  const queue = [...batches];
  const eraseBatch = vi.fn((): Promise<OrganizationErasureBatch> =>
    Promise.resolve(queue.shift() ?? { outcome: 'none-left' }),
  );
  const adapter: OrganizationDataEraser = { eraseBatch };
  return { adapter, eraseBatch };
}

describe('EraseOrganization', () => {
  it('erases nothing of an organization without a tombstone', async () => {
    const memory = deletionMemory();
    const [, scheduled] = OrganizationDeletion.initial(atelierNord).schedule(
      1,
      new Date('2027-01-01T10:00:00.000Z'),
    );
    memory.states.set(atelierNord, scheduled.snapshot);
    const { adapter, eraseBatch } = eraser([]);

    await expect(
      new EraseOrganization(memory.work, adapter, () => erasedAt).execute({
        organizationId: atelierNord,
      }),
    ).resolves.toEqual({ outcome: 'not-deleted' });
    expect(eraseBatch).not.toHaveBeenCalled();
  });

  it('erases batch after batch until none is left, even after an empty contended batch, then records the end', async () => {
    const memory = deletionMemory();
    const [, deleted] = OrganizationDeletion.initial(atelierNord).delete(2, deletedAt);
    memory.states.set(atelierNord, deleted.snapshot);
    const { adapter, eraseBatch } = eraser([
      { outcome: 'erased', table: 'jobs', rows: 3 },
      { outcome: 'erased', table: 'automation_runs', rows: 500 },
      { outcome: 'erased', table: 'automation_runs', rows: 0 },
      { outcome: 'erased', table: 'automation_rules', rows: 12 },
    ]);

    await expect(
      new EraseOrganization(memory.work, adapter, () => erasedAt).execute({
        organizationId: atelierNord,
      }),
    ).resolves.toEqual({ outcome: 'erased', batches: 4, rows: 515 });
    expect(eraseBatch).toHaveBeenCalledTimes(5);
    expect(memory.states.get(atelierNord)?.erasedAt).toEqual(erasedAt);
  });

  it('keeps the first end of the erasure when it runs again', async () => {
    const memory = deletionMemory();
    const [, deleted] = OrganizationDeletion.initial(atelierNord).delete(2, deletedAt);
    memory.states.set(atelierNord, deleted.finishErasure(erasedAt).snapshot);
    const { adapter } = eraser([]);

    await expect(
      new EraseOrganization(memory.work, adapter, () => new Date()).execute({
        organizationId: atelierNord,
      }),
    ).resolves.toEqual({ outcome: 'erased', batches: 0, rows: 0 });
    expect(memory.states.get(atelierNord)?.erasedAt).toEqual(erasedAt);
  });

  it('starts no batch once its signal aborted and leaves the erasure unfinished', async () => {
    const memory = deletionMemory();
    const [, deleted] = OrganizationDeletion.initial(atelierNord).delete(2, deletedAt);
    memory.states.set(atelierNord, deleted.snapshot);
    const { adapter, eraseBatch } = eraser([]);

    await expect(
      new EraseOrganization(memory.work, adapter, () => erasedAt).execute({
        organizationId: atelierNord,
        signal: AbortSignal.abort(),
      }),
    ).rejects.toThrow();
    expect(eraseBatch).not.toHaveBeenCalled();
    expect(memory.states.get(atelierNord)?.erasedAt).toBeNull();
  });

  it('fails without recording the end while trigger jobs of the organization still run', async () => {
    const memory = deletionMemory();
    const [, deleted] = OrganizationDeletion.initial(atelierNord).delete(2, deletedAt);
    memory.states.set(atelierNord, deleted.snapshot);
    const { adapter } = eraser([
      { outcome: 'erased', table: 'automation_runs', rows: 4 },
      { outcome: 'busy' },
    ]);

    await expect(
      new EraseOrganization(memory.work, adapter, () => erasedAt).execute({
        organizationId: atelierNord,
      }),
    ).rejects.toThrow('running trigger jobs');
    expect(memory.states.get(atelierNord)?.erasedAt).toBeNull();
  });
});
