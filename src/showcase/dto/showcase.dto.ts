import {
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
import { PRODUCT_PHOTOS_MAX } from '../../products/product-rules';

/**
 * Shows a product in the live, or changes the one shown: [productId] puts that
 * product up (replacing any other); without it, the one up now changes.
 */
export class SetShowcaseDto {
  @IsOptional()
  @IsUUID()
  productId?: string;

  // Which of its photos everyone sees, from 0.
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(PRODUCT_PHOTOS_MAX - 1)
  photo?: number;

  // Shrunk to a tag (name and price), for when the seller holds it to the camera.
  @IsOptional()
  @IsBoolean()
  minimized?: boolean;

  // Where it sits on the stage, 0 to 1 across and down.
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(1)
  x?: number;

  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(1)
  y?: number;
}

/** A page of who wanted a product: `cursor` is the last one's id. */
export class ProductWantsQueryDto {
  @IsOptional()
  @IsString()
  @IsUUID()
  cursor?: string;
}
