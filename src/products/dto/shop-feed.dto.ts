import { ProductCategory, ProductCondition } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { PRODUCT_PRICE_MAX_MINOR } from '../product-rules';
import { SEARCH_QUERY_MAX, SEARCH_SORTS, SearchSort } from '../product-search';

const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() || undefined : value;

// Query strings carry "true"/"false"; anything else is left to fail validation.
const flag = ({ value }: { value: unknown }) =>
  value === 'true' || value === '1' ? true : value === 'false' || value === '0' ? false : value;

// An opaque cursor from the page before.
const CURSOR_MAX = 200;

export class ShopFeedQueryDto {
  @IsOptional()
  @IsEnum(ProductCategory)
  category?: ProductCategory;

  @IsOptional()
  @IsString()
  @MaxLength(CURSOR_MAX)
  cursor?: string;
}

export class ShopSearchQueryDto {
  // What was typed. Optional: filters alone browse.
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(SEARCH_QUERY_MAX)
  q?: string;

  @IsOptional()
  @IsEnum(ProductCategory)
  category?: ProductCategory;

  // Prices in cents (santim), as products store them.
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(PRODUCT_PRICE_MAX_MINOR)
  minPrice?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(PRODUCT_PRICE_MAX_MINOR)
  maxPrice?: number;

  @IsOptional()
  @IsEnum(ProductCondition)
  condition?: ProductCondition;

  @IsOptional()
  @Transform(flag)
  @IsBoolean()
  inStock?: boolean;

  // Only products whose seller is live now.
  @IsOptional()
  @Transform(flag)
  @IsBoolean()
  liveNow?: boolean;

  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(60)
  city?: string;

  @IsOptional()
  @IsIn(SEARCH_SORTS)
  sort?: SearchSort;

  @IsOptional()
  @IsString()
  @MaxLength(CURSOR_MAX)
  cursor?: string;
}

export class ShopsSearchQueryDto {
  @Transform(trimmed)
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  q!: string;
}
