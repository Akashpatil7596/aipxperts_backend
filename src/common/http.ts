import {
  BadRequestException,
  ConflictException,
  Injectable,
  type PipeTransform,
} from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

/**
 * "May be left out, but not null". @IsOptional() would also skip validation
 * for null, letting `{"name": null}` reach the database.
 */
export const IsOptionalNotNull = () =>
  ValidateIf((_obj, value) => value !== undefined);

const OBJECT_ID = /^[a-f0-9]{24}$/i;

/** 400 for a path id that cannot be a Mongo ObjectId. */
@Injectable()
export class ParseObjectIdPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (!OBJECT_ID.test(value)) {
      throw new BadRequestException('Invalid id');
    }
    return value.toLowerCase();
  }
}

export class PaginationQueryDto {
  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;

  @ApiPropertyOptional({ description: 'Case-insensitive text search' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
}

/** A case-insensitive "contains" regex for user input, with metacharacters escaped. */
export function containsRegex(text: string): RegExp {
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
}

/** Turns a Mongo duplicate-key error into a 409; rethrows anything else. */
export function rethrowDuplicate(error: unknown, message: string): never {
  if (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  ) {
    throw new ConflictException(message);
  }
  throw error;
}
