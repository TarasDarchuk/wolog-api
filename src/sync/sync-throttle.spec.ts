jest.mock('uuid', () => ({ v4: jest.fn(() => 'uuid') }));

import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { APP_GUARD } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { SyncController } from './sync.controller';
import { SyncService } from './sync.service';
import { UsersController } from '../users/users.controller';
import { UserThrottlerGuard } from '../common/guards/user-throttler.guard';
import { ConnectorAuthGuard } from '../common/guards/connector-auth.guard';
import { HttpExceptionFilter } from '../common/filters/http-exception.filter';

/** Stands in for the global JwtAuthGuard: the user id comes from a header. */
@Injectable()
class FakeAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context
      .switchToHttp()
      .getRequest<{ headers: Record<string, string>; user?: object }>();
    req.user = { id: req.headers['x-user'] ?? 'user-1' };
    return true;
  }
}

/**
 * Real ThrottlerModule config (global 60/min, as in AppModule), the real
 * UserThrottlerGuard and HttpExceptionFilter, real SyncController over HTTP.
 */
describe('Sync rate limits (HTTP)', () => {
  let app: INestApplication;
  let warn: jest.SpyInstance;
  const syncService = {
    push: jest.fn().mockResolvedValue({}),
    pull: jest.fn().mockResolvedValue({}),
    getStatus: jest.fn().mockResolvedValue({}),
  };

  const push = (user = 'user-1') =>
    request(app.getHttpServer())
      .post('/sync/push')
      .set('x-user', user)
      .send({ workouts: [{ notes: 'private workout note' }] });

  beforeEach(async () => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60000, limit: 60 }])],
      controllers: [SyncController],
      providers: [
        { provide: SyncService, useValue: syncService },
        { provide: ConnectorAuthGuard, useValue: { authenticate: jest.fn() } },
        { provide: ConfigService, useValue: { get: () => undefined } },
        { provide: APP_GUARD, useClass: FakeAuthGuard },
        { provide: APP_GUARD, useClass: UserThrottlerGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
  });

  afterEach(async () => {
    await app.close();
    warn.mockRestore();
  });

  it('allows 300 pushes a minute, then 429 with Retry-After and retryAfterSeconds', async () => {
    for (let i = 0; i < 300; i++) {
      const res = await push();
      expect(res.status).toBe(200);
    }

    const blocked = await push();

    expect(blocked.status).toBe(429);
    expect(blocked.headers['retry-after']).toBe('10');
    expect(blocked.body).toEqual(
      expect.objectContaining({ statusCode: 429, retryAfterSeconds: 10 }),
    );
    // The push payload never reaches the logs on 429
    const logged = (warn.mock.calls as unknown[][]).map((c) => String(c[0]));
    expect(logged.some((l) => l.startsWith('429 POST /sync/push'))).toBe(true);
    expect(logged.join('\n')).not.toContain('private workout note');

    // Buckets are per route and per user
    const pull = await request(app.getHttpServer())
      .post('/sync/pull')
      .set('x-user', 'user-1')
      .send({});
    expect(pull.status).toBe(200);
    expect((await push('user-2')).status).toBe(200);
  });

  it('keeps the global 60/min on other sync routes', async () => {
    for (let i = 0; i < 60; i++) {
      const res = await request(app.getHttpServer()).get('/sync/status');
      expect(res.status).toBe(200);
    }

    const blocked = await request(app.getHttpServer()).get('/sync/status');

    expect(blocked.status).toBe(429);
    expect(blocked.headers['retry-after']).toBe('60');
    expect(blocked.body).toEqual(
      expect.objectContaining({ retryAfterSeconds: 60 }),
    );
  });
});

describe('Route throttle overrides', () => {
  const meta = (key: string, handler: unknown) =>
    Reflect.getMetadata(
      `THROTTLER:${key}default`,
      handler as object,
    ) as unknown;
  const handlerOf = (controller: { prototype: object }, name: string) =>
    (controller.prototype as Record<string, unknown>)[name];

  it('PUT /users/me/pro: 10 per minute', () => {
    const handler = handlerOf(UsersController, 'setPro');
    expect(meta('LIMIT', handler)).toBe(10);
    expect(meta('TTL', handler)).toBe(60000);
  });

  it('sync push/pull: 300 per minute, blocked for 10 s once over', () => {
    for (const handler of [
      handlerOf(SyncController, 'push'),
      handlerOf(SyncController, 'pull'),
    ]) {
      expect(meta('LIMIT', handler)).toBe(300);
      expect(meta('TTL', handler)).toBe(60000);
      expect(meta('BLOCK_DURATION', handler)).toBe(10000);
    }
  });
});
