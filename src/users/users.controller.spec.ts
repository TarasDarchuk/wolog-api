jest.mock('uuid', () => ({
  v4: jest.fn(() => 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'),
}));

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { APP_GUARD } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import { UsersController } from './users.controller';
import {
  ageFromBirthDate,
  TrainingProfileService,
} from './training-profile.service';
import { isValidBirthDate } from './dto/training-profile.dto';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { AdaptyApiService } from '../subscriptions/adapty-api.service';
import { AuthService } from '../auth/auth.service';
import { JwtStrategy } from '../auth/strategies/jwt.strategy';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import {
  createMockPrismaService,
  createMockStorageService,
  MockPrismaService,
  USER_ID,
} from '../__mocks__/prisma.mock';

const SECRET = 'test-secret';

const FULL_PROFILE = {
  goals: ['getStronger', 'gainMuscle'],
  level: 'intermediate',
  equipment: 'dumbbells',
  daysPerWeek: 4,
  useMetric: false,
  starterProgramId: 'beginner-full-body',
  onboardingCompletedAt: '2026-10-08T10:00:00.000Z',
  sex: 'female',
  birthDate: '1990-05-20',
  heightCm: 172.5,
};

/**
 * Real controller, services, ValidationPipe and JWT guard over HTTP. Prisma
 * is mocked with an in-memory TrainingProfile table so PUT → GET round-trips.
 */
describe('UsersController — training profile (HTTP)', () => {
  let app: INestApplication;
  let prisma: MockPrismaService;
  let token: string;
  let profiles: Map<string, Record<string, unknown>>;

  const put = (body: unknown) =>
    request(app.getHttpServer())
      .put('/users/me/training-profile')
      .set('Authorization', `Bearer ${token}`)
      .send(body as object);

  const getMe = () =>
    request(app.getHttpServer())
      .get('/users/me')
      .set('Authorization', `Bearer ${token}`);

  beforeEach(async () => {
    prisma = createMockPrismaService();
    profiles = new Map();

    const strip = (row: Record<string, unknown>) => {
      const { userId: _u, createdAt: _c, ...rest } = row;
      return rest;
    };
    prisma.trainingProfile.upsert.mockImplementation(
      async ({ where, create, update }: any) => {
        const existing = profiles.get(where.userId);
        const row = {
          ...(existing ?? create),
          ...(existing ? update : {}),
          updatedAt: new Date(),
        };
        profiles.set(where.userId, row);
        return strip(row);
      },
    );
    prisma.trainingProfile.findUnique.mockImplementation(
      async ({ where }: any) => {
        const row = profiles.get(where.userId);
        return row ? strip(row) : null;
      },
    );
    prisma.user.findUnique.mockImplementation(async () => {
      const row = profiles.get(USER_ID);
      return {
        id: USER_ID,
        email: 'test@example.com',
        displayName: 'Test',
        appleUserId: 'apple-1',
        googleUserId: null,
        isPro: false,
        createdAt: new Date(),
        trainingProfile: row ? strip(row) : null,
      };
    });

    const config = {
      get: jest.fn((key: string, def?: unknown) =>
        key === 'JWT_SECRET' ? SECRET : def,
      ),
    };

    const moduleRef = await Test.createTestingModule({
      imports: [PassportModule, JwtModule.register({ secret: SECRET })],
      controllers: [UsersController],
      providers: [
        AuthService,
        TrainingProfileService,
        SubscriptionsService,
        { provide: AdaptyApiService, useValue: {} },
        JwtStrategy,
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: ConfigService, useValue: config },
        { provide: PrismaService, useValue: prisma },
        { provide: StorageService, useValue: createMockStorageService() },
      ],
    }).compile();

    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    token = moduleRef.get(JwtService).sign({ sub: USER_ID });
  });

  afterEach(async () => {
    await app.close();
  });

  it('returns trainingProfile: null on GET /users/me before any PUT', async () => {
    const res = await getMe().expect(200);
    expect(res.body.trainingProfile).toBeNull();
    expect(res.body.id).toBe(USER_ID);
    expect(res.body.hasApple).toBe(true);
  });

  it('gives an account without a cohort (older app version) full access', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: USER_ID,
      email: 'test@example.com',
      displayName: 'Test',
      appleUserId: 'apple-1',
      googleUserId: null,
      isPro: false,
      proExpiresAt: null,
      paywallCohort: null,
      createdAt: new Date(),
      trainingProfile: null,
    });

    const res = await getMe().expect(200);
    const body = res.body as { paywallCohort: unknown; access: unknown };

    expect(body.paywallCohort).toBeNull();
    expect(body.access).toBe('full');
  });

  it('reports a new-cohort account without Pro as locked', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: USER_ID,
      email: 'test@example.com',
      displayName: 'Test',
      appleUserId: 'apple-1',
      googleUserId: null,
      isPro: false,
      proExpiresAt: null,
      paywallCohort: 'NEW',
      createdAt: new Date(),
      trainingProfile: null,
    });

    const res = await getMe().expect(200);
    const body = res.body as { paywallCohort: unknown; access: unknown };

    expect(body.paywallCohort).toBe('new');
    expect(body.access).toBe('locked');
  });

  it('round-trips PUT → GET /users/me', async () => {
    const putRes = await put(FULL_PROFILE).expect(200);
    expect(putRes.body).toMatchObject(FULL_PROFILE);
    expect(putRes.body.updatedAt).toEqual(expect.any(String));
    expect(putRes.body.userId).toBeUndefined();

    const res = await getMe().expect(200);
    expect(res.body.trainingProfile).toMatchObject(FULL_PROFILE);
    expect(res.body.trainingProfile.updatedAt).toEqual(expect.any(String));
  });

  it('stores onboardingCompletedAt as a Date', async () => {
    await put(FULL_PROFILE).expect(200);
    expect(profiles.get(USER_ID)!.onboardingCompletedAt).toEqual(
      new Date(FULL_PROFILE.onboardingCompletedAt),
    );
  });

  it('stores birthDate as a UTC-midnight Date and returns it as yyyy-MM-dd', async () => {
    const putRes = await put(FULL_PROFILE).expect(200);
    expect(profiles.get(USER_ID)!.birthDate).toEqual(
      new Date('1990-05-20T00:00:00.000Z'),
    );
    expect(putRes.body.birthDate).toBe('1990-05-20');
    expect((await getMe()).body.trainingProfile).toMatchObject({
      sex: 'female',
      birthDate: '1990-05-20',
      heightCm: 172.5,
    });
  });

  it('full replace: omitted fields become null (goals → [])', async () => {
    await put(FULL_PROFILE).expect(200);

    const res = await put({ level: 'advanced', useMetric: null }).expect(200);

    expect(res.body).toMatchObject({
      goals: [],
      level: 'advanced',
      equipment: null,
      daysPerWeek: null,
      useMetric: null,
      starterProgramId: null,
      onboardingCompletedAt: null,
    });
    expect((await getMe()).body.trainingProfile).toMatchObject({
      goals: [],
      level: 'advanced',
      equipment: null,
    });
  });

  describe('About-you fields: omitted key keeps, null clears', () => {
    const ABOUT_YOU = {
      sex: 'female',
      birthDate: '1990-05-20',
      heightCm: 172.5,
    };
    const {
      sex: _s,
      birthDate: _b,
      heightCm: _h,
      ...OLD_CLIENT_PROFILE
    } = FULL_PROFILE;

    it('a PUT without the keys (older app) keeps the stored values', async () => {
      await put(FULL_PROFILE).expect(200);

      const res = await put({
        ...OLD_CLIENT_PROFILE,
        level: 'advanced',
      }).expect(200);

      expect(res.body).toMatchObject({ ...ABOUT_YOU, level: 'advanced' });
      expect((await getMe()).body.trainingProfile).toMatchObject(ABOUT_YOU);
      expect(profiles.get(USER_ID)!.birthDate).toEqual(
        new Date('1990-05-20T00:00:00.000Z'),
      );
    });

    it('an empty body keeps them too, while other fields are cleared', async () => {
      await put(FULL_PROFILE).expect(200);
      const res = await put({}).expect(200);
      expect(res.body).toMatchObject({ ...ABOUT_YOU, goals: [], level: null });
    });

    it('explicit nulls clear them', async () => {
      await put(FULL_PROFILE).expect(200);

      const res = await put({
        ...OLD_CLIENT_PROFILE,
        sex: null,
        birthDate: null,
        heightCm: null,
      }).expect(200);

      expect(res.body).toMatchObject({
        sex: null,
        birthDate: null,
        heightCm: null,
      });
      expect(profiles.get(USER_ID)!.birthDate).toBeNull();
    });

    it('clears one and keeps the others', async () => {
      await put(FULL_PROFILE).expect(200);
      const res = await put({ heightCm: null }).expect(200);
      expect(res.body).toMatchObject({
        sex: 'female',
        birthDate: '1990-05-20',
        heightCm: null,
      });
    });

    it('new values update them', async () => {
      await put(FULL_PROFILE).expect(200);

      const res = await put({
        sex: 'male',
        birthDate: '1985-01-31',
        heightCm: 180,
      }).expect(200);

      expect(res.body).toMatchObject({
        sex: 'male',
        birthDate: '1985-01-31',
        heightCm: 180,
      });
      expect((await getMe()).body.trainingProfile).toMatchObject({
        sex: 'male',
        birthDate: '1985-01-31',
        heightCm: 180,
      });
    });

    it('omits them from the write when absent, sends null when null', async () => {
      await put({ level: 'beginner' }).expect(200);
      const first = prisma.trainingProfile.upsert.mock.calls[0][0];
      expect(first.update).not.toHaveProperty('sex');
      expect(first.update).not.toHaveProperty('birthDate');
      expect(first.update).not.toHaveProperty('heightCm');

      await put({ sex: null, birthDate: null, heightCm: null }).expect(200);
      const second = prisma.trainingProfile.upsert.mock.calls[1][0];
      expect(second.update).toMatchObject({
        sex: null,
        birthDate: null,
        heightCm: null,
      });
    });
  });

  it('accepts an empty body and explicit nulls', async () => {
    await put({}).expect(200);
    await put({
      goals: null,
      level: null,
      equipment: null,
      daysPerWeek: null,
      useMetric: null,
      starterProgramId: null,
      onboardingCompletedAt: null,
      sex: null,
      birthDate: null,
      heightCm: null,
    }).expect(200);
  });

  it('accepts the About-you edges', async () => {
    await put({ sex: 'male', heightCm: 100 }).expect(200);
    const res = await put({ sex: 'other' }).expect(200);
    expect(res.body.sex).toBe('other');
    expect((await getMe()).body.trainingProfile.sex).toBe('other');
    await put({ heightCm: 250 }).expect(200);
    await put({ heightCm: 180 }).expect(200);
    await put({ birthDate: '2000-02-29' }).expect(200);
    const today = new Date().toISOString().slice(0, 10);
    await put({ birthDate: today }).expect(200);
  });

  it.each([
    ['unknown goal', { goals: ['getRipped'] }],
    ['three goals', { goals: ['gainMuscle', 'getStronger', 'loseWeight'] }],
    ['duplicate goal', { goals: ['gainMuscle', 'gainMuscle'] }],
    ['goals not an array', { goals: 'gainMuscle' }],
    ['bad level', { level: 'expert' }],
    ['bad equipment', { equipment: 'kettlebells' }],
    ['1 day per week', { daysPerWeek: 1 }],
    ['7 days per week', { daysPerWeek: 7 }],
    ['fractional days', { daysPerWeek: 3.5 }],
    ['useMetric not boolean', { useMetric: 'yes' }],
    ['bad date', { onboardingCompletedAt: 'yesterday' }],
    ['unknown field', { weightUnit: 'kg' }],
    ['unknown sex', { sex: 'nonbinary' }],
    ['sex wrong case', { sex: 'Other' }],
    ['sex not a string', { sex: 1 }],
    ['birthDate with time', { birthDate: '1990-05-20T00:00:00Z' }],
    ['birthDate wrong format', { birthDate: '20.05.1990' }],
    ['birthDate unpadded', { birthDate: '1990-5-20' }],
    ['birthDate not a real day', { birthDate: '1990-02-30' }],
    ['birthDate not a leap year', { birthDate: '2001-02-29' }],
    ['birthDate month 13', { birthDate: '1990-13-01' }],
    ['birthDate in the future', { birthDate: '2999-01-01' }],
    ['birthDate over 120 years ago', { birthDate: '1850-01-01' }],
    ['birthDate a number', { birthDate: 19900520 }],
    ['height too small', { heightCm: 99.9 }],
    ['height too large', { heightCm: 250.1 }],
    ['height two decimals', { heightCm: 172.55 }],
    ['height a string', { heightCm: '172' }],
  ])('400 on %s', async (_name, body) => {
    await put(body).expect(400);
    expect(prisma.trainingProfile.upsert).not.toHaveBeenCalled();
  });

  it('accepts the edges of daysPerWeek (2 and 6)', async () => {
    await put({ daysPerWeek: 2 }).expect(200);
    await put({ daysPerWeek: 6 }).expect(200);
  });

  it('401 without a token', async () => {
    await request(app.getHttpServer())
      .put('/users/me/training-profile')
      .send(FULL_PROFILE)
      .expect(401);
    await request(app.getHttpServer()).get('/users/me').expect(401);
    expect(prisma.trainingProfile.upsert).not.toHaveBeenCalled();
  });

  it('401 with a token signed by another secret', async () => {
    const forged = new JwtService({ secret: 'other' }).sign({ sub: USER_ID });
    await request(app.getHttpServer())
      .put('/users/me/training-profile')
      .set('Authorization', `Bearer ${forged}`)
      .send(FULL_PROFILE)
      .expect(401);
  });
});

describe('isValidBirthDate / ageFromBirthDate', () => {
  const now = new Date('2026-12-17T12:00:00.000Z');

  it('allows "today" in UTC+14 but not the day after', () => {
    expect(isValidBirthDate('2026-12-18', now)).toBe(true);
    expect(isValidBirthDate('2026-12-19', now)).toBe(false);
  });

  it('allows exactly 120 years ago, not a day earlier', () => {
    expect(isValidBirthDate('1906-12-17', now)).toBe(true);
    expect(isValidBirthDate('1906-12-16', now)).toBe(false);
  });

  it('counts whole years, birthday inclusive', () => {
    expect(ageFromBirthDate('1990-12-17', now)).toBe(36);
    expect(ageFromBirthDate('1990-12-18', now)).toBe(35);
    expect(ageFromBirthDate('1991-01-01', now)).toBe(35);
    expect(ageFromBirthDate('1990-06-01', now)).toBe(36);
  });
});

describe('TrainingProfile schema', () => {
  // Account deletion is `prisma.user.delete`; the profile goes with it via
  // the FK cascade (also verified against Postgres for the migration).
  it('cascades on user delete', () => {
    const schema = readFileSync(
      join(__dirname, '../../prisma/schema.prisma'),
      'utf8',
    );
    const model = schema.match(/model TrainingProfile \{[\s\S]*?\n\}/)![0];
    expect(model).toMatch(
      /user\s+User\s+@relation\(fields: \[userId\], references: \[id\], onDelete: Cascade\)/,
    );
    const migration = readFileSync(
      join(
        __dirname,
        '../../prisma/migrations/20261008160000_add_training_profile/migration.sql',
      ),
      'utf8',
    );
    expect(migration).toMatch(
      /FOREIGN KEY \("userId"\) REFERENCES "User"\("id"\) ON DELETE CASCADE/,
    );
  });

  it('adds the About-you columns to the same row (deleted with it)', () => {
    const migration = readFileSync(
      join(
        __dirname,
        '../../prisma/migrations/20261217120000_training_profile_about_you/migration.sql',
      ),
      'utf8',
    );
    expect(migration).toMatch(/ALTER TABLE "TrainingProfile"/);
    expect(migration).toMatch(/"birthDate" DATE/);
    expect(migration).toMatch(/"heightCm" DOUBLE PRECISION/);
    expect(migration).toMatch(/"sex" TEXT/);
    expect(migration).not.toMatch(/CREATE TABLE|REFERENCES/);
  });
});
