import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  CurrentUser,
  RequirePermissions,
  TenantId,
  TenantScoped,
} from '../common/decorators.js';
import { ParseObjectIdPipe } from '../common/http.js';
import type { JwtPayload } from '../common/request-context.js';
import {
  ApproveVersionDto,
  ReasonDto,
  ReviewQueueQueryDto,
} from './dto/review.dto.js';
import { ReviewsService } from './reviews.service.js';

const VERSION_ROUTE = 'content/:id/versions/:versionId';

@ApiTags('reviews')
@ApiBearerAuth()
@TenantScoped()
@Controller()
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Post(`${VERSION_ROUTE}/submit`)
  @RequirePermissions('review.submit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Submit the current version for review' })
  @ApiOkResponse({ description: 'The version, now in review' })
  @ApiNotFoundResponse()
  @ApiConflictResponse({
    description: 'Not the current version, or not a draft',
  })
  submit(
    @TenantId() tenantId: string,
    @Param('id', ParseObjectIdPipe) id: string,
    @Param('versionId', ParseObjectIdPipe) versionId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.reviews.submit(tenantId, id, versionId, user.sub);
  }

  @Post(`${VERSION_ROUTE}/approve`)
  @RequirePermissions('review.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Approve a version under review' })
  @ApiOkResponse({ description: 'The version, now approved' })
  @ApiNotFoundResponse()
  @ApiForbiddenResponse({
    description: 'Self-approval, when the tenant does not allow it',
  })
  @ApiConflictResponse({
    description: 'Not in review, superseded, or decided concurrently',
  })
  approve(
    @TenantId() tenantId: string,
    @Param('id', ParseObjectIdPipe) id: string,
    @Param('versionId', ParseObjectIdPipe) versionId: string,
    @Body() dto: ApproveVersionDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.reviews.approve(
      tenantId,
      id,
      versionId,
      user.sub,
      dto.comment || null,
    );
  }

  @Post(`${VERSION_ROUTE}/reject`)
  @RequirePermissions('review.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reject a version under review (reason required)' })
  @ApiOkResponse({ description: 'The version, now rejected' })
  @ApiNotFoundResponse()
  @ApiConflictResponse({
    description: 'Not in review, or decided concurrently',
  })
  reject(
    @TenantId() tenantId: string,
    @Param('id', ParseObjectIdPipe) id: string,
    @Param('versionId', ParseObjectIdPipe) versionId: string,
    @Body() dto: ReasonDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.reviews.reject(tenantId, id, versionId, user.sub, dto.reason);
  }

  @Post(`${VERSION_ROUTE}/revoke-approval`)
  @RequirePermissions('review.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Revoke an approval (reason required)',
    description:
      'Sends the version back to review. Refused while the version is published. ' +
      'A scheduled publication of it will be skipped.',
  })
  @ApiOkResponse({ description: 'The version, back in review' })
  @ApiNotFoundResponse()
  @ApiConflictResponse({ description: 'Not approved, or published' })
  revoke(
    @TenantId() tenantId: string,
    @Param('id', ParseObjectIdPipe) id: string,
    @Param('versionId', ParseObjectIdPipe) versionId: string,
    @Body() dto: ReasonDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.reviews.revoke(tenantId, id, versionId, user.sub, dto.reason);
  }

  @Get('reviews/queue')
  @RequirePermissions('review.approve')
  @ApiOperation({
    summary: 'Items awaiting review, oldest first',
    description:
      'Each item comes with its current version; `isOwnSubmission` marks those the caller may not approve under the self-approval rule.',
  })
  queue(
    @TenantId() tenantId: string,
    @Query() query: ReviewQueueQueryDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.reviews.queue(tenantId, query, user.sub);
  }
}
