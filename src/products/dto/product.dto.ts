import { ProductCategory, ProductCondition } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { PageQueryDto } from '../../common/pagination/page-query.dto';
import {
  PRODUCT_CAPTION_MAX,
  PRODUCT_DESCRIPTION_MAX,
  PRODUCT_PHOTO_TYPES,
  PRODUCT_PHOTOS_MAX,
  PRODUCT_PHOTOS_MIN,
  PRODUCT_PRICE_MAX_MINOR,
  PRODUCT_PRICE_MIN_MINOR,
  PRODUCT_REASON_MAX,
  PRODUCT_REASON_MIN,
  PRODUCT_STOCK_MAX,
  PRODUCT_TAG_MAX,
  PRODUCT_TAGS_MAX,
  PRODUCT_TITLE_MAX,
  PRODUCT_TITLE_MIN,
  ProductPhotoType,
} from '../product-rules';
import type { ProductFilter } from '../products.service';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

// --- The seller (the app) ----------------------------------------------------------

export class ProductPhotoUploadUrlDto {
  @IsIn(Object.keys(PRODUCT_PHOTO_TYPES))
  contentType!: ProductPhotoType;
}

export class DiscardProductPhotosDto {
  // Photos uploaded in the form but not kept: removed there, or the form left unsaved.
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(PRODUCT_PHOTOS_MAX * 2)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  keys!: string[];
}

export class CreateProductDto {
  @Transform(trim)
  @IsString()
  @MinLength(PRODUCT_TITLE_MIN, { message: 'Give the product a name' })
  @MaxLength(PRODUCT_TITLE_MAX)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(PRODUCT_CAPTION_MAX)
  caption?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(PRODUCT_DESCRIPTION_MAX)
  description?: string | null;

  // In santim: 1 birr = 100.
  @IsInt()
  @Min(PRODUCT_PRICE_MIN_MINOR, { message: 'The price must be at least 1 birr' })
  @Max(PRODUCT_PRICE_MAX_MINOR, { message: 'The price is too high' })
  priceMinor!: number;

  @IsEnum(ProductCategory)
  category!: ProductCategory;

  @IsOptional()
  @IsEnum(ProductCondition)
  condition?: ProductCondition;

  // Null: not tracked.
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(0)
  @Max(PRODUCT_STOCK_MAX)
  stock?: number | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PRODUCT_TAGS_MAX * 2)
  @IsString({ each: true })
  @MaxLength(PRODUCT_TAG_MAX * 2, { each: true })
  tags?: string[];

  // Upload keys from photo-upload-url, the cover first.
  @IsArray()
  @ArrayMinSize(PRODUCT_PHOTOS_MIN, { message: 'Add at least one photo' })
  @ArrayMaxSize(PRODUCT_PHOTOS_MAX, { message: `Add at most ${PRODUCT_PHOTOS_MAX} photos` })
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  photos!: string[];
}

/** The fields to change; the rest stay as they are. */
export class UpdateProductDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(PRODUCT_TITLE_MIN, { message: 'Give the product a name' })
  @MaxLength(PRODUCT_TITLE_MAX)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(PRODUCT_CAPTION_MAX)
  caption?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(PRODUCT_DESCRIPTION_MAX)
  description?: string | null;

  @IsOptional()
  @IsInt()
  @Min(PRODUCT_PRICE_MIN_MINOR, { message: 'The price must be at least 1 birr' })
  @Max(PRODUCT_PRICE_MAX_MINOR, { message: 'The price is too high' })
  priceMinor?: number;

  @IsOptional()
  @IsEnum(ProductCategory)
  category?: ProductCategory;

  @IsOptional()
  @IsEnum(ProductCondition)
  condition?: ProductCondition;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(0)
  @Max(PRODUCT_STOCK_MAX)
  stock?: number | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PRODUCT_TAGS_MAX * 2)
  @IsString({ each: true })
  @MaxLength(PRODUCT_TAG_MAX * 2, { each: true })
  tags?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMinSize(PRODUCT_PHOTOS_MIN, { message: 'Add at least one photo' })
  @ArrayMaxSize(PRODUCT_PHOTOS_MAX, { message: `Add at most ${PRODUCT_PHOTOS_MAX} photos` })
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  photos?: string[];
}

export class SoldOutDto {
  @IsBoolean()
  soldOut!: boolean;
}

// --- Buyers (the app) ----------------------------------------------------------------

export class ShopPageQueryDto {
  // The last product's id of the page before.
  @IsOptional()
  @IsUUID('all')
  cursor?: string;
}

// --- Staff (the console) -------------------------------------------------------------

const FILTERS: ProductFilter[] = ['VISIBLE', 'SOLD_OUT', 'HIDDEN', 'REMOVED', 'DELETED', 'ALL'];

export class ListProductsQueryDto extends PageQueryDto {
  @IsOptional()
  @IsIn(FILTERS)
  state?: ProductFilter;

  @IsOptional()
  @IsUUID('all')
  sellerId?: string;

  @IsOptional()
  @IsEnum(ProductCategory)
  category?: ProductCategory;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  q?: string;
}

/** Hiding or removing: what the seller reads. */
export class ProductModerationDto {
  @Transform(trim)
  @IsString()
  @MinLength(PRODUCT_REASON_MIN, {
    message: `Explain it to the seller in at least ${PRODUCT_REASON_MIN} characters`,
  })
  @MaxLength(PRODUCT_REASON_MAX)
  reason!: string;
}
