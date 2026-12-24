import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockRemove = vi.fn();
const mockList = vi.fn();
const mockUpload = vi.fn();

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    storage: {
      from: () => ({
        upload: mockUpload,
        remove: mockRemove,
        list: mockList,
      }),
    },
  }),
}));

const mockCounterInc = vi.fn();
vi.mock('../lib/metrics', () => ({
  storageCleanupFailures: { inc: mockCounterInc },
}));

import {
  deleteStorageObject,
  findOrphanedStorageObjects,
  publishWithCompensation,
} from './supabaseStorage';

describe('supabaseStorage cleanup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('deletes the uploaded blob when the DB insert fails', async () => {
    mockUpload.mockResolvedValue({ data: { path: 'resources/abc.png' }, error: null });
    mockRemove.mockResolvedValue({ data: [{ name: 'resources/abc.png' }], error: null });

    const dbInsert = vi.fn().mockRejectedValue(new Error('db down'));

    await expect(
      publishWithCompensation('resources/abc.png', Buffer.from('x'), dbInsert),
    ).rejects.toThrow('db down');

    expect(mockRemove).toHaveBeenCalledWith(['resources/abc.png']);
  });

  it('logs and counts cleanup failures with structured object keys', async () => {
    mockUpload.mockResolvedValue({ data: { path: 'resources/abc.png' }, error: null });
    mockRemove.mockResolvedValue({ data: null, error: { message: 'boom' } });

    const dbInsert = vi.fn().mockRejectedValue(new Error('db down'));

    await expect(
      publishWithCompensation('resources/abc.png', Buffer.from('x'), dbInsert),
    ).rejects.toThrow('db down');

    expect(mockCounterInc).toHaveBeenCalledWith({ objectKey: 'resources/abc.png' });
  });

  it('deletes a storage object on permanent resource removal', async () => {
    mockRemove.mockResolvedValue({ data: [{ name: 'resources/abc.png' }], error: null });

    await deleteStorageObject('resources/abc.png');

    expect(mockRemove).toHaveBeenCalledWith(['resources/abc.png']);
  });

  it('detects orphaned blobs not referenced by any resources row', async () => {
    mockList.mockResolvedValue({
      data: [{ name: 'orphan.png' }, { name: 'referenced.png' }],
      error: null,
    });

    const referencedKeys = new Set(['resources/referenced.png']);
    const orphans = await findOrphanedStorageObjects('resources', referencedKeys);

    expect(orphans).toEqual(['resources/orphan.png']);
  });
});
