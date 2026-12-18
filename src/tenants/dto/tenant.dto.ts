import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { IsOptionalNotNull } from '../../common/http.js';

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const slug = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

export class TenantSettingsDto {
  @ApiPropertyOptional({ default: false })
  @IsOptionalNotNull()
  @IsBoolean()
  allowSelfApproval?: boolean;
}

export class CreateTenantDto {
  @ApiProperty({ example: 'Initech Press' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @ApiProperty({ example: 'initech', pattern: SLUG.source })
  @Transform(slug)
  @IsString()
  @Matches(SLUG, {
    message: 'slug must be lowercase letters, digits and dashes',
  })
  @MaxLength(60)
  slug: string;

  @ApiPropertyOptional({ type: TenantSettingsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => TenantSettingsDto)
  settings?: TenantSettingsDto;
}

export class UpdateTenantDto {
  @ApiPropertyOptional()
  @IsOptionalNotNull()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({ pattern: SLUG.source })
  @IsOptionalNotNull()
  @Transform(slug)
  @IsString()
  @Matches(SLUG, {
    message: 'slug must be lowercase letters, digits and dashes',
  })
  @MaxLength(60)
  slug?: string;

  @ApiPropertyOptional({
    type: TenantSettingsDto,
    description: 'Only the keys sent are changed',
  })
  @IsOptionalNotNull()
  @ValidateNested()
  @Type(() => TenantSettingsDto)
  settings?: TenantSettingsDto;
}
