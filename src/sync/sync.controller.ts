import {
  Controller,
  Post,
  Get,
  Body,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { SyncService } from './sync.service.js';
import { SyncPushRequestDto } from './dto/sync-push.dto.js';
import { SyncPullRequestDto } from './dto/sync-pull.dto.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';

/**
 * Push/pull get their own, higher limit: a fresh install or re-login with a
 * big history pages through many requests in a row (client batches ≤25
 * workouts / ≤100 flat records per push). Throttler buckets are per route
 * and per user (UserThrottlerGuard tracker + class/handler in the key), so
 * this doesn't loosen any other endpoint. Once over the limit the caller is
 * blocked for 10 s; the client honours Retry-After.
 */
export const SYNC_THROTTLE = {
  default: { limit: 300, ttl: 60_000, blockDuration: 10_000 },
};

@Controller('sync')
export class SyncController {
  constructor(private readonly syncService: SyncService) {}

  @Post('push')
  @Throttle(SYNC_THROTTLE)
  @HttpCode(HttpStatus.OK)
  push(@CurrentUser('id') userId: string, @Body() dto: SyncPushRequestDto) {
    return this.syncService.push(userId, dto);
  }

  @Post('pull')
  @Throttle(SYNC_THROTTLE)
  @HttpCode(HttpStatus.OK)
  pull(@CurrentUser('id') userId: string, @Body() dto: SyncPullRequestDto) {
    return this.syncService.pull(userId, dto);
  }

  @Post('purge')
  @HttpCode(HttpStatus.OK)
  purge(@CurrentUser('id') userId: string) {
    return this.syncService.purge(userId);
  }

  @Get('status')
  getStatus(@CurrentUser('id') userId: string) {
    return this.syncService.getStatus(userId);
  }
}
