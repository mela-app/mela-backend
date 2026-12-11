import { ProductCategory, SellerStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { PageQueryDto } from '../../common/pagination/page-query.dto';
import {
  ABOUT_MAX,
  CITY_MAX,
  DECISION_REASON_MAX,
  DECISION_REASON_MIN,
  MAX_CUSTOM_PRODUCT_LIMIT,
  SHOP_NAME_MAX,
  SHOP_NAME_MIN,
} from '../seller-rules';
import type { SellerFilter } from '../sellers.service';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

// --- The person (the app) --------------------------------------------------------

export class UpdateShopDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(SHOP_NAME_MIN, {
    message: `Give your shop a name of at least ${SHOP_NAME_MIN} letters`,
  })
  @MaxLength(SHOP_NAME_MAX)
  shopName?: string;

  // Checked and put in international form by the service (normalizePhone).
  @IsOptional()
  @IsString()
  @MaxLength(32)
  phone?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(2, { message: 'Enter your city' })
  @MaxLength(CITY_MAX)
  city?: string;

  @IsOptional()
  @IsEnum(ProductCategory)
  category?: ProductCategory;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(ABOUT_MAX)
  about?: string | null;
}

export class ApplySellerDto {
  @Transform(trim)
  @IsString()
  @MinLength(SHOP_NAME_MIN, {
    message: `Give your shop a name of at least ${SHOP_NAME_MIN} letters`,
  })
  @MaxLength(SHOP_NAME_MAX)
  shopName!: string;

  @IsString()
  @MaxLength(32)
  phone!: string;

  @Transform(trim)
  @IsString()
  @MinLength(2, { message: 'Enter your city' })
  @MaxLength(CITY_MAX)
  city!: string;

  @IsEnum(ProductCategory)
  category!: ProductCategory;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(ABOUT_MAX)
  about?: string;

  // The seller rules' version the person read and agreed to (SELLER_POLICY_VERSION).
  @IsString()
  @MaxLength(20)
  policyVersion!: string;
}

/** Asking to stop selling: optionally, why. */
export class RequestCloseDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(DECISION_REASON_MAX)
  reason?: string;
}

// --- Staff (the console) -----------------------------------------------------------

const FILTERS: SellerFilter[] = [...Object.values(SellerStatus), 'ALL', 'CLOSE_REQUESTED'];

export class ListSellersQueryDto extends PageQueryDto {
  @IsOptional()
  @IsIn(FILTERS)
  status?: SellerFilter;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  q?: string;
}

/** Approving or resuming: nothing to say. */
export class SellerDecisionDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(DECISION_REASON_MAX)
  reason?: string;
}

/** Rejecting, pausing or revoking: what the seller reads. */
export class SellerDecisionWithReasonDto {
  @Transform(trim)
  @IsString()
  @MinLength(DECISION_REASON_MIN, {
    message: `Explain it to the seller in at least ${DECISION_REASON_MIN} characters`,
  })
  @MaxLength(DECISION_REASON_MAX)
  reason!: string;
}

export class SellerLimitDto {
  // Null: back to the plan's limit.
  @ValidateIf((_, value) => value !== null)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_CUSTOM_PRODUCT_LIMIT)
  productLimit!: number | null;
}
