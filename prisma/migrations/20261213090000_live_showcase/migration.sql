-- AlterTable
ALTER TABLE "streams" ADD COLUMN     "showcaseMinimized" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "showcasePhoto" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "showcaseProductId" UUID,
ADD COLUMN     "showcaseX" DOUBLE PRECISION NOT NULL DEFAULT 0.04,
ADD COLUMN     "showcaseY" DOUBLE PRECISION NOT NULL DEFAULT 0.06;

-- CreateTable
CREATE TABLE "live_products" (
    "streamId" TEXT NOT NULL,
    "productId" UUID NOT NULL,
    "firstShownAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastShownAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "live_products_pkey" PRIMARY KEY ("streamId","productId")
);

-- CreateTable
CREATE TABLE "product_wants" (
    "id" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "streamId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_wants_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "live_products_productId_idx" ON "live_products"("productId");

-- CreateIndex
CREATE INDEX "product_wants_productId_id_idx" ON "product_wants"("productId", "id" DESC);

-- CreateIndex
CREATE INDEX "product_wants_userId_idx" ON "product_wants"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "product_wants_streamId_productId_userId_key" ON "product_wants"("streamId", "productId", "userId");

-- CreateIndex
CREATE INDEX "streams_showcaseProductId_idx" ON "streams"("showcaseProductId");

-- AddForeignKey
ALTER TABLE "streams" ADD CONSTRAINT "streams_showcaseProductId_fkey" FOREIGN KEY ("showcaseProductId") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_products" ADD CONSTRAINT "live_products_streamId_fkey" FOREIGN KEY ("streamId") REFERENCES "streams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_products" ADD CONSTRAINT "live_products_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_wants" ADD CONSTRAINT "product_wants_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_wants" ADD CONSTRAINT "product_wants_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_wants" ADD CONSTRAINT "product_wants_streamId_fkey" FOREIGN KEY ("streamId") REFERENCES "streams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

