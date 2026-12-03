import { ThrottlerException } from '@nestjs/throttler';
import {
  BadRequestException,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { HttpExceptionFilter } from './http-exception.filter.js';
import { ShareRateLimitedException } from '../../shares/shares.service.js';

describe('HttpExceptionFilter', () => {
  let filter: HttpExceptionFilter;
  let warn: jest.SpyInstance;
  let json: jest.Mock;

  function run(
    exception: Error,
    body: unknown = { notes: 'private note' },
    headers: Record<string, string> = {},
  ) {
    json = jest.fn();
    const response = {
      status: jest.fn(() => ({ json })),
      getHeader: (name: string) => headers[name],
    };
    const request = { method: 'POST', url: '/api/v1/sync/push', body };
    filter.catch(
      exception as never,
      {
        switchToHttp: () => ({
          getRequest: () => request,
          getResponse: () => response,
        }),
      } as never,
    );
    return response;
  }

  const firstLog = () => String((warn.mock.calls as unknown[][])[0][0]);

  beforeEach(() => {
    filter = new HttpExceptionFilter();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => warn.mockRestore());

  it('logs 4xx with the redacted request body', () => {
    run(new BadRequestException('bad'));

    expect(warn).toHaveBeenCalledTimes(1);
    expect(firstLog()).toContain('Body: {"notes":"private note"}');
  });

  it('logs 401 without the request body', () => {
    const response = run(new UnauthorizedException());

    expect(warn).toHaveBeenCalledTimes(1);
    expect(firstLog()).toContain('401 POST /api/v1/sync/push');
    expect(firstLog()).not.toContain('private note');
    expect(response.status).toHaveBeenCalledWith(401);
  });

  it('does not log router 404s for unknown paths', () => {
    const response = run(
      new NotFoundException('Cannot GET /wp/?rest_route=/'),
      undefined,
    );

    expect(warn).not.toHaveBeenCalled();
    expect(response.status).toHaveBeenCalledWith(404);
  });

  it('still logs our own 404s', () => {
    run(new NotFoundException('Photo not found'));

    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('logs 429 without the request body and adds retryAfterSeconds from Retry-After', () => {
    const response = run(new ThrottlerException(), undefined, {
      'Retry-After': '10',
    });

    expect(response.status).toHaveBeenCalledWith(429);
    expect(json).toHaveBeenCalledWith({
      statusCode: 429,
      message: 'ThrottlerException: Too Many Requests',
      retryAfterSeconds: 10,
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(firstLog()).toContain('429 POST /api/v1/sync/push');
    expect(firstLog()).not.toContain('Body:');
  });

  it('never logs the push payload on 429', () => {
    run(new ThrottlerException(), { workouts: [{ notes: 'private note' }] });

    expect(firstLog()).not.toContain('private note');
  });

  it('falls back to the exception retryAfterSeconds, keeping its body', () => {
    run(new ShareRateLimitedException(3600));

    expect(json).toHaveBeenCalledWith({
      statusCode: 429,
      message: 'Share creation rate limit exceeded',
      retryAfterSeconds: 3600,
    });
  });
});
