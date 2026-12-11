import { ProductSearchListener } from './product-search.listener';

describe('ProductSearchListener', () => {
  const prisma = { $executeRaw: jest.fn() };
  const listener = () => new ProductSearchListener(prisma as never);

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.$executeRaw.mockResolvedValue(3);
  });

  // The seller whose products were rebuilt, or null.
  const refreshed = () =>
    prisma.$executeRaw.mock.calls.length === 0
      ? null
      : JSON.stringify(prisma.$executeRaw.mock.calls[0].slice(1));

  it("rebuilds a seller's products when the shop's name or city changes", async () => {
    await listener().onSellerUpdated({ userId: 's1', fields: ['shopName'] });
    expect(refreshed()).toContain('s1');
  });

  it('leaves them when something not searched changes', async () => {
    await listener().onSellerUpdated({ userId: 's1', fields: ['phone', 'about'] });
    await listener().onProfileUpdated({ userId: 's1', fields: ['bio'] });
    expect(refreshed()).toBeNull();
  });

  it('rebuilds them when the seller renames themselves, or staff do', async () => {
    await listener().onProfileUpdated({ userId: 's1', fields: ['username'] });
    await listener().onProfileModerated({
      userId: 's2',
      actorId: 'staff',
      reason: 'Offensive name',
      changes: { displayName: { from: 'x', to: 'User' } },
    });
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(2);
  });

  it('never fails the rename it follows', async () => {
    prisma.$executeRaw.mockRejectedValue(new Error('db down'));
    await expect(
      listener().onProfileUpdated({ userId: 's1', fields: ['displayName'] }),
    ).resolves.toBeUndefined();
  });
});
