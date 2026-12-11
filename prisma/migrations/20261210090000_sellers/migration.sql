-- Live shopping, phase 1: seller applications and sellers (docs/features/shop.md).
-- CreateEnum
CREATE TYPE "SellerStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'PAUSED', 'REVOKED');

-- CreateEnum
CREATE TYPE "SellerPlan" AS ENUM ('FREE');

-- CreateEnum
CREATE TYPE "ProductCategory" AS ENUM ('CLOTHING', 'SHOES', 'BEAUTY', 'ELECTRONICS', 'HOME', 'KIDS', 'FOOD', 'OTHER');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AdminPermission" ADD VALUE 'VIEW_SHOP';
ALTER TYPE "AdminPermission" ADD VALUE 'MANAGE_SHOP';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "NotificationType" ADD VALUE 'SELLER_APPROVED';
ALTER TYPE "NotificationType" ADD VALUE 'SELLER_REJECTED';
ALTER TYPE "NotificationType" ADD VALUE 'SELLER_PAUSED';
ALTER TYPE "NotificationType" ADD VALUE 'SELLER_RESUMED';
ALTER TYPE "NotificationType" ADD VALUE 'SELLER_REVOKED';

-- AlterEnum
ALTER TYPE "AuditCategory" ADD VALUE 'SHOP';

-- CreateTable
CREATE TABLE "seller_profiles" (
    "userId" TEXT NOT NULL,
    "status" "SellerStatus" NOT NULL DEFAULT 'PENDING',
    "shopName" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "category" "ProductCategory" NOT NULL,
    "about" TEXT,
    "plan" "SellerPlan" NOT NULL DEFAULT 'FREE',
    "productLimit" INTEGER,
    "policyVersion" TEXT NOT NULL,
    "policyAcceptedAt" TIMESTAMP(3) NOT NULL,
    "appliedAt" TIMESTAMP(3) NOT NULL,
    "approvedAt" TIMESTAMP(3),
    "decidedAt" TIMESTAMP(3),
    "decidedById" TEXT,
    "decisionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "seller_profiles_pkey" PRIMARY KEY ("userId")
);

-- CreateIndex
CREATE INDEX "seller_profiles_status_appliedAt_idx" ON "seller_profiles"("status", "appliedAt");

-- AddForeignKey
ALTER TABLE "seller_profiles" ADD CONSTRAINT "seller_profiles_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seller_profiles" ADD CONSTRAINT "seller_profiles_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

