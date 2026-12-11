-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "NotificationType" ADD VALUE 'SELLER_CLOSED';
ALTER TYPE "NotificationType" ADD VALUE 'SELLER_CLOSE_DECLINED';

-- AlterEnum
ALTER TYPE "SellerStatus" ADD VALUE 'CLOSED';

-- AlterTable
ALTER TABLE "seller_profiles" ADD COLUMN     "closeReason" TEXT,
ADD COLUMN     "closeRequestedAt" TIMESTAMP(3);

