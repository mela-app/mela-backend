import { ContactChannel } from '@prisma/client';
import { IsEnum, IsOptional, IsUUID } from 'class-validator';

/** A buyer tapped Call or Message on a product - in a live, when [streamId] is set. */
export class ProductContactDto {
  @IsEnum(ContactChannel)
  channel!: ContactChannel;

  @IsOptional()
  @IsUUID()
  streamId?: string;
}

/** A page of who contacted the seller about a product: `cursor` is the last one's id. */
export class ProductContactsQueryDto {
  @IsOptional()
  @IsUUID()
  cursor?: string;
}
