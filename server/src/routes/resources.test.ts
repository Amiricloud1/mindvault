import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockRemove = vi.fn();
const mockUpload = vi.fn();
const mockFrom = vi.fn(() => ({
  upload: mockUpload,
  remove: mockRemove,
  getPublicUrl: vi.fn(() => ({ data: { publicUrl: 'https://example.com/file' } })),
}));

vi.mock('../storage/supabaseStorage', () => ({
  supabaseStorage: {
    from: mockFrom,
    remove: mockRemove,
    upload: mockUpload,
  },
  deleteStorageObject: mockRemove,
  listStorageObjects: vi.fn(),
}));

const mockInsert = vi.fn();
const mockDelete = vi.fn();
const mockSelect = vi.fn();

vi.mock('../db', () => ({
  db: {
    insert: mockInsert,
    delete: mockDelete,
    select: mockSelect,
  },
}));

const mockCounterInc = vi.fn();
vi.mock('../lib/metrics', () => ({
  storageCleanupFailures: { inc: mockCounterInc },
  storageCleanupSuccesses: { inc: vi.fn() },
}));

const mockLoggerError = vi.fn();
vi.mock('../lib/logger', () => ({
  logger: {
    error: mockLoggerError,
    info: vi.fn(),
    warn: vi.fn(),
  },
}));

describe('resource storage cleanup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('deletes uploaded blob when DB insert fails after upload', async () => {
    mockUpload.mockResolvedValue({ data: { path: 'resources/abc/file.pdf' }, error: null });
    mockInsert.mockReturnValue({
      values: vi.fn().mockReturnValue({
        returning: vi.fn().mockRejectedValue(new Error('DB insert failed')),
      }),
    });
    mockRemove.mockResolvedValue({ data: null, error: null });

    const { publishResourceWithCleanup } = await import('./resources');

    await expect(
      publishResourceWithCleanup({
        resourceId: 'abc',
        storagePath: 'resources/abc/file.pdf',
        file: Buffer.from('test'),
        contentType: 'application/pdf',
      })
    ).rejects.toThrow('DB insert failed');

    expect(mockRemove).toHaveBeenCalledWith(['resources/abc/file.pdf']);
  });

  it('logs structured object key and increments counter when cleanup fails', async () => {
    mockUpload.mockResolvedValue({ data: { path: 'resources/xyz/file.pdf' }, error: null });
    mockInsert.mockReturnValue({
      values: vi.fn().mockReturnValue({
        returning: vi.fn().mockRejectedValue(new Error('DB insert failed')),
      }),
    });
    mockRemove.mockResolvedValue({ data: null, error: new Error('storage unavailable') });

    const { publishResourceWithCleanup } = await import('./resources');

    await expect(
      publishResourceWithCleanup({
        resourceId: 'xyz',
        storagePath: 'resources/xyz/file.pdf',
        file: Buffer.from('test'),
        contentType: 'application/pdf',
      })
    ).rejects.toThrow('DB insert failed');

    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({ objectKey: 'resources/xyz/file.pdf' }),
      expect.any(String)
    );
    expect(mockCounterInc).toHaveBeenCalled();
  });

  it('removes storage object when resource is permanently deleted', async () => {
    mockDelete.mockReturnValue({
      where: vi.fn().mockReturnValue({
        returning: vi.fn().mockResolvedValue([{ id: 'abc', storagePath: 'resources/abc/file.pdf' }]),
      }),
    });
    mockRemove.mockResolvedValue({ data: null, error: null });

    const { deleteResourceWithCleanup } = await import('./resources');

    await deleteResourceWithCleanup('abc');

    expect(mockRemove).toHaveBeenCalledWith(['resources/abc/file.pdf']);
  });

  it('detects orphaned blobs not referenced by any resources row', async () => {
    const { findOrphanedStorageObjects } = await import('./resources');

    const storageObjects = [
      { name: 'resources/abc/file.pdf' },
      { name: 'resources/orphan/file.pdf' },
    ];
    const referencedPaths = ['resources/abc/file.pdf'];

    const orphans = await findOrphanedStorageObjects(storageObjects, referencedPaths);

    expect(orphans).toEqual(['resources/orphan/file.pdf']);
  });
});
