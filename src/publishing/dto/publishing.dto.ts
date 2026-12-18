import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDate, IsIn, IsOptional, Matches } from 'class-validator';
import { PaginationQueryDto } from '../../common/http.js';
import { LOCALE_PATTERN } from '../../content/schemas/content.schema.js';
import {
  SCHEDULE_STATUSES,
  type ScheduleStatus,
} from '../schemas/publish-schedule.schema.js';

export const SCHEDULE_WINDOWS = ['upcoming', 'past'] as const;
export type ScheduleWindow = (typeof SCHEDULE_WINDOWS)[number];

export class ListSchedulesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: SCHEDULE_WINDOWS,
    description:
      'upcoming: pending or processing, soonest first. past: done, skipped or cancelled, most recently finished first. Omit for all, newest first.',
  })
  @IsOptional()
  @IsIn(SCHEDULE_WINDOWS)
  when?: ScheduleWindow;

  @ApiPropertyOptional({ enum: SCHEDULE_STATUSES })
  @IsOptional()
  @IsIn(SCHEDULE_STATUSES)
  status?: ScheduleStatus;

  @ApiPropertyOptional({ example: 'en' })
  @IsOptional()
  @Matches(LOCALE_PATTERN, { message: 'Invalid locale' })
  locale?: string;
}

export class ScheduleDto {
  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2027-01-15T09:00:00Z',
    description: 'When to publish; must be in the future',
  })
  @Type(() => Date)
  @IsDate({ message: 'runAt must be an ISO 8601 date-time' })
  runAt: Date;
}
