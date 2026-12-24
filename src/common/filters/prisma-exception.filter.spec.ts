import { HttpStatus } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaExceptionFilter } from './prisma-exception.filter';

function makeHost() {
  const response = {
    status: jest.fn().mockReturnThis(),
    setHeader: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  };
  const host = {
    switchToHttp: () => ({ getResponse: () => response }),
  };
  return { host: host as any, response };
}

function known(code: string) {
  return new Prisma.PrismaClientKnownRequestError('boom', {
    code,
    clientVersion: 'test',
  });
}

describe('PrismaExceptionFilter', () => {
  const filter = new PrismaExceptionFilter();

  it.each(['EAI_AGAIN', 'P1001', 'P2024', 'ECONNRESET'])(
    'answers 503 with Retry-After when the database is unreachable (%s)',
    (code) => {
      const { host, response } = makeHost();
      filter.catch(known(code), host);
      expect(response.status).toHaveBeenCalledWith(
        HttpStatus.SERVICE_UNAVAILABLE,
      );
      expect(response.setHeader).toHaveBeenCalledWith('Retry-After', '5');
    },
  );

  it('answers 503 for an initialization error', () => {
    const { host, response } = makeHost();
    filter.catch(
      new Prisma.PrismaClientInitializationError('no db', 'test', 'P1001'),
      host,
    );
    expect(response.status).toHaveBeenCalledWith(
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  });

  it('keeps the mapping of request errors', () => {
    const { host, response } = makeHost();
    filter.catch(known('P2002'), host);
    expect(response.status).toHaveBeenCalledWith(HttpStatus.CONFLICT);

    const other = makeHost();
    filter.catch(known('P2010'), other.host);
    expect(other.response.status).toHaveBeenCalledWith(
      HttpStatus.INTERNAL_SERVER_ERROR,
    );
    expect(other.response.setHeader).not.toHaveBeenCalled();
  });
});
