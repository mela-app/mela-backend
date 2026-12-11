-- CreateEnum
CREATE TYPE "ContactChannel" AS ENUM ('CALL', 'MESSAGE');

-- AlterTable
ALTER TABLE "direct_messages" ADD COLUMN     "productId" UUID;

-- CreateTable
CREATE TABLE "product_contacts" (
    "id" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "buyerId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "channel" "ContactChannel" NOT NULL,
    "streamId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_contacts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "product_contacts_productId_id_idx" ON "product_contacts"("productId", "id" DESC);

-- CreateIndex
CREATE INDEX "product_contacts_sellerId_createdAt_idx" ON "product_contacts"("sellerId", "createdAt");

-- CreateIndex
CREATE INDEX "product_contacts_buyerId_productId_channel_createdAt_idx" ON "product_contacts"("buyerId", "productId", "channel", "createdAt");

-- CreateIndex
CREATE INDEX "product_contacts_streamId_idx" ON "product_contacts"("streamId");

-- CreateIndex
CREATE INDEX "direct_messages_productId_idx" ON "direct_messages"("productId");

-- AddForeignKey
ALTER TABLE "direct_messages" ADD CONSTRAINT "direct_messages_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_contacts" ADD CONSTRAINT "product_contacts_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_contacts" ADD CONSTRAINT "product_contacts_buyerId_fkey" FOREIGN KEY ("buyerId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_contacts" ADD CONSTRAINT "product_contacts_streamId_fkey" FOREIGN KEY ("streamId") REFERENCES "streams"("id") ON DELETE SET NULL ON UPDATE CASCADE;

