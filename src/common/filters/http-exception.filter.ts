import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { safeBodyForLog } from '../utils/redact.js';

@Catch(HttpException)
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('HTTP');

  catch(exception: HttpException, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const request = ctx.getRequest<Request>();
    const response = ctx.getResponse<Response>();
    const status: number = exception.getStatus();
    const tooManyRequests = status === (HttpStatus.TOO_MANY_REQUESTS as number);
    const body = tooManyRequests
      ? rateLimitBody(exception, response)
      : exception.getResponse();

    if (status >= 400 && status < 500 && !isUnknownRoute(status, body)) {
      // An expired access token is routine (the app refreshes and retries),
      // and a 429 is usually a big sync push — don't dump the user's workout
      // payload into the logs for either.
      const bodyPart =
        status === (HttpStatus.UNAUTHORIZED as number) || tooManyRequests
          ? ''
          : `Body: ${safeBodyForLog(request.body)} | `;
      this.logger.warn(
        `${status} ${request.method} ${request.url} | ${bodyPart}` +
          `Error: ${JSON.stringify(body)}`,
      );
    }

    response.status(status).json(body);
  }
}

/**
 * 429 body: `{statusCode, message, retryAfterSeconds}`. The Retry-After header
 * (set by the throttler, or by SharesController) stays the source of truth;
 * the body mirrors it for clients that only read JSON.
 */
function rateLimitBody(
  exception: HttpException,
  response: Response,
): Record<string, unknown> {
  const raw = exception.getResponse();
  const base: Record<string, unknown> =
    typeof raw === 'object' && raw !== null
      ? { ...(raw as Record<string, unknown>) }
      : { statusCode: HttpStatus.TOO_MANY_REQUESTS, message: String(raw) };
  const header = Number(response.getHeader?.('Retry-After'));
  const own = (exception as { retryAfterSeconds?: unknown }).retryAfterSeconds;
  const retryAfterSeconds =
    Number.isFinite(header) && header >= 0
      ? Math.ceil(header)
      : typeof own === 'number' && Number.isFinite(own)
        ? Math.ceil(own)
        : DEFAULT_RETRY_AFTER_SECONDS;
  return { ...base, retryAfterSeconds };
}

/** Fallback when nothing says how long to wait: the global throttler window. */
const DEFAULT_RETRY_AFTER_SECONDS = 60;

/** Express router 404 ("Cannot GET /wp/…") — scanner noise, not our 404s. */
function isUnknownRoute(status: number, body: unknown): boolean {
  if (status !== (HttpStatus.NOT_FOUND as number)) return false;
  const message = (body as { message?: unknown } | null)?.message;
  return typeof message === 'string' && /^Cannot [A-Z]+ \//.test(message);
}
