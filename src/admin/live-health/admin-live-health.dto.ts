import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { PageQueryDto } from '../../common/pagination/page-query.dto';

/** The Live health page's list: lives measured in the last [days]. */
export class LiveHealthListQueryDto extends PageQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(30)
  days: number = 7;
}

/** An export: the latest measured lives in the last [days], or one live ([streamId]). */
export class LiveHealthExportQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(30)
  days: number = 7;

  @IsOptional()
  @IsUUID()
  streamId?: string;
}
