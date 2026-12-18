import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { IsOptionalNotNull, PaginationQueryDto } from '../../common/http.js';
import {
  CONTENT_STATUSES,
  LOCALE_PATTERN,
  SLUG_PATTERN,
  type ContentStatus,
} from '../schemas/content.schema.js';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const lower = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;
/** Blank category means "none". */
const category = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() || null : value;

const SLUG_MESSAGE = 'slug must be lowercase letters, digits and dashes';
const LOCALE_MESSAGE = 'locale must be a language tag such as en or pt-BR';
const MAX_BODY = 200_000;

export class CreateContentDto {
  @ApiProperty({ example: 'en', pattern: LOCALE_PATTERN.source })
  @IsString()
  @Matches(LOCALE_PATTERN, { message: LOCALE_MESSAGE })
  locale: string;

  @ApiProperty({ example: 'Hello world' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title: string;

  @ApiProperty({ example: 'hello-world', pattern: SLUG_PATTERN.source })
  @Transform(lower)
  @IsString()
  @Matches(SLUG_PATTERN, { message: SLUG_MESSAGE })
  @MaxLength(120)
  slug: string;

  @ApiPropertyOptional({ default: '' })
  @IsOptionalNotNull()
  @IsString()
  @MaxLength(MAX_BODY)
  body?: string;

  @ApiProperty({ example: 'article' })
  @Transform(lower)
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  contentType: string;

  @ApiPropertyOptional({ example: 'news', nullable: true })
  @Transform(category)
  @IsOptional()
  @IsString()
  @MaxLength(80)
  category?: string | null;
}

/**
 * Every field optional. A request that changes nothing creates no version.
 * `category: null` clears the category.
 */
export class UpdateContentDto {
  @ApiPropertyOptional()
  @IsOptionalNotNull()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({ pattern: SLUG_PATTERN.source })
  @IsOptionalNotNull()
  @Transform(lower)
  @IsString()
  @Matches(SLUG_PATTERN, { message: SLUG_MESSAGE })
  @MaxLength(120)
  slug?: string;

  @ApiPropertyOptional()
  @IsOptionalNotNull()
  @IsString()
  @MaxLength(MAX_BODY)
  body?: string;

  @ApiPropertyOptional()
  @IsOptionalNotNull()
  @Transform(lower)
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  contentType?: string;

  @ApiPropertyOptional({ nullable: true })
  @Transform(category)
  @ValidateIf((_o, v) => v !== undefined && v !== null)
  @IsString()
  @MaxLength(80)
  category?: string | null;
}

/** A new language variant. Body, type and category default to the source item's. */
export class CreateTranslationDto {
  @ApiProperty({ example: 'pt-BR', pattern: LOCALE_PATTERN.source })
  @IsString()
  @Matches(LOCALE_PATTERN, { message: LOCALE_MESSAGE })
  locale: string;

  @ApiProperty({ example: 'Olá mundo' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title: string;

  @ApiProperty({ example: 'ola-mundo', pattern: SLUG_PATTERN.source })
  @Transform(lower)
  @IsString()
  @Matches(SLUG_PATTERN, { message: SLUG_MESSAGE })
  @MaxLength(120)
  slug: string;

  @ApiPropertyOptional({ description: "Defaults to the source item's body" })
  @IsOptionalNotNull()
  @IsString()
  @MaxLength(MAX_BODY)
  body?: string;

  @ApiPropertyOptional({ description: "Defaults to the source item's type" })
  @IsOptionalNotNull()
  @Transform(lower)
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  contentType?: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "Defaults to the source item's category",
  })
  @Transform(category)
  @ValidateIf((_o, v) => v !== undefined && v !== null)
  @IsString()
  @MaxLength(80)
  category?: string | null;
}

export const CONTENT_SORT_FIELDS = [
  'updatedAt',
  'createdAt',
  'title',
  'status',
] as const;

export class ListContentQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: CONTENT_STATUSES })
  @IsOptional()
  @IsIn(CONTENT_STATUSES)
  status?: ContentStatus;

  @ApiPropertyOptional({ example: 'en' })
  @IsOptional()
  @Matches(LOCALE_PATTERN, { message: LOCALE_MESSAGE })
  locale?: string;

  @ApiPropertyOptional({ example: 'article' })
  @IsOptional()
  @Transform(lower)
  @IsString()
  @MaxLength(50)
  contentType?: string;

  @ApiPropertyOptional({ example: 'news' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(80)
  category?: string;

  @ApiPropertyOptional({ enum: CONTENT_SORT_FIELDS, default: 'updatedAt' })
  @IsOptional()
  @IsIn(CONTENT_SORT_FIELDS)
  sortBy: (typeof CONTENT_SORT_FIELDS)[number] = 'updatedAt';

  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'desc' })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder: 'asc' | 'desc' = 'desc';
}
