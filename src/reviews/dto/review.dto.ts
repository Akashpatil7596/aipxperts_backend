import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/http.js';
import { LOCALE_PATTERN } from '../../content/schemas/content.schema.js';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class ApproveVersionDto {
  @ApiPropertyOptional({
    description: 'Optional comment kept with the decision',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  comment?: string;
}

/** Reject and revoke: a reason is required, and stored with the decision. */
export class ReasonDto {
  @ApiProperty({ example: 'The intro paragraph cites an outdated figure.' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'reason is required' })
  @MaxLength(2000)
  reason: string;
}

export class ReviewQueueQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ example: 'en' })
  @IsOptional()
  @Matches(LOCALE_PATTERN)
  locale?: string;

  @ApiPropertyOptional({ example: 'article' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsString()
  @MaxLength(50)
  contentType?: string;
}
