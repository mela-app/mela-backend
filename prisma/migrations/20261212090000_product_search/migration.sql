-- Product search (live shopping phase 3).
--
-- pg_trgm matches parts of words and spelling mistakes. It ships with
-- PostgreSQL; if the app's database user may not create extensions, run
-- `CREATE EXTENSION IF NOT EXISTS pg_trgm;` once as an admin first.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "searchText" TEXT NOT NULL DEFAULT '';

-- Fill it for products that already exist. Same text as
-- src/products/product-search.ts (refreshSearchText) builds.
UPDATE "products" p
SET "searchText" = lower(regexp_replace(concat_ws(' ',
      p."title", p."caption", array_to_string(p."tags", ' '), p."description", lower(p."category"::text),
      s."shopName", s."city", u."username", u."displayName"
    ), '\s+', ' ', 'g'))
FROM "seller_profiles" s
JOIN "users" u ON u."id" = s."userId"
WHERE s."userId" = p."sellerId";

-- CreateIndex
CREATE INDEX "seller_profiles_shopName_idx" ON "seller_profiles" USING GIN ("shopName" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "products_status_id_idx" ON "products"("status", "id" DESC);

-- CreateIndex
CREATE INDEX "products_searchText_idx" ON "products" USING GIN ("searchText" gin_trgm_ops);
