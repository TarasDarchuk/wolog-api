import { UnauthorizedException, ConflictException } from '@nestjs/common';
import { AuthService } from './auth.service';
import {
  createMockPrismaService,
  MockPrismaService,
  USER_ID,
  makeExistingUser,
  createMockStorageService,
  MockStorageService,
} from '../__mocks__/prisma.mock';

// ─── External library mocks ─────────────────────────────────────────────────

jest.mock('apple-signin-auth', () => ({
  verifyIdToken: jest.fn(),
}));

jest.mock('bcrypt', () => ({
  hash: jest.fn().mockResolvedValue('hashed-token'),
  compare: jest.fn(),
}));

jest.mock('uuid', () => ({
  v4: jest.fn().mockReturnValue('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'),
}));

import * as appleSignin from 'apple-signin-auth';
import * as bcrypt from 'bcrypt';

// ─── Helper: build AuthService with mocked deps ─────────────────────────────

function createAuthService(
  prisma: MockPrismaService,
  opts: {
    googleClientId?: string;
    appleClientId?: string;
    appleWebClientId?: string;
    storage?: MockStorageService;
  } = {},
) {
  const mockJwtService = {
    sign: jest.fn().mockReturnValue('jwt-access-token'),
  };

  const mockConfigService = {
    get: jest.fn((key: string, defaultValue?: unknown) => {
      const config: Record<string, unknown> = {
        APPLE_CLIENT_ID: opts.appleClientId ?? 'com.tarasdarchuk.wolog',
        JWT_ACCESS_EXPIRY: '15m',
        JWT_REFRESH_EXPIRY_DAYS: 30,
      };
      if (opts.appleWebClientId) {
        config['APPLE_WEB_CLIENT_ID'] = opts.appleWebClientId;
      }
      if (opts.googleClientId) {
        config['GOOGLE_CLIENT_ID'] = opts.googleClientId;
      }
      return config[key] ?? defaultValue;
    }),
  };

  // Stub user lookup for generateTokens()
  prisma.user.findUniqueOrThrow.mockResolvedValue(makeExistingUser());
  prisma.refreshToken.create.mockResolvedValue({ id: 'rt-2' });

  return new AuthService(
    prisma as any,
    mockJwtService as any,
    mockConfigService as any,
    (opts.storage ?? createMockStorageService()) as any,
  );
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('AuthService', () => {
  let prisma: MockPrismaService;

  beforeEach(() => {
    prisma = createMockPrismaService();
    jest.clearAllMocks();
    // Re-set default for uuid and bcrypt after clearAllMocks
    (bcrypt.hash as jest.Mock).mockResolvedValue('hashed-token');
    (bcrypt.compare as jest.Mock).mockResolvedValue(false);
    const uuid = require('uuid');
    uuid.v4.mockReturnValue('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
  });

  // ─── Sign in with Apple ────────────────────────────────────────────────

  describe('signInWithApple', () => {
    it('verifies against the configured bundle ID', async () => {
      const service = createAuthService(prisma);
      (appleSignin.verifyIdToken as jest.Mock).mockResolvedValue({
        sub: 'apple-existing',
      });
      prisma.user.findUnique.mockResolvedValue(makeExistingUser());

      await service.signInWithApple({ identityToken: 'valid-token' });

      expect(appleSignin.verifyIdToken).toHaveBeenCalledWith('valid-token', {
        audience: ['com.tarasdarchuk.wolog'],
      });
    });

    it('accepts a comma-separated list of bundle IDs', async () => {
      const service = createAuthService(prisma, {
        appleClientId: 'com.tarasdarchuk.wolog, com.tarasdarchuk.wolog.dev,',
      });
      (appleSignin.verifyIdToken as jest.Mock).mockResolvedValue({
        sub: 'apple-existing',
      });
      prisma.user.findUnique.mockResolvedValue(makeExistingUser());

      await service.signInWithApple({ identityToken: 'valid-token' });

      expect(appleSignin.verifyIdToken).toHaveBeenCalledWith('valid-token', {
        audience: ['com.tarasdarchuk.wolog', 'com.tarasdarchuk.wolog.dev'],
      });
    });

    it('also accepts the web Services ID', async () => {
      const service = createAuthService(prisma, {
        appleWebClientId: 'com.tarasdarchuk.wolog.web',
      });
      (appleSignin.verifyIdToken as jest.Mock).mockResolvedValue({
        sub: 'apple-existing',
      });
      prisma.user.findUnique.mockResolvedValue(makeExistingUser());

      await service.signInWithApple({ identityToken: 'valid-token' });

      expect(appleSignin.verifyIdToken).toHaveBeenCalledWith('valid-token', {
        audience: ['com.tarasdarchuk.wolog', 'com.tarasdarchuk.wolog.web'],
      });
    });

    it('creates a new user on first sign-in', async () => {
      const service = createAuthService(prisma);
      (appleSignin.verifyIdToken as jest.Mock).mockResolvedValue({
        sub: 'apple-new',
        email: 'new@test.com',
      });
      prisma.user.findUnique.mockResolvedValue(null); // no existing by appleUserId or email
      prisma.user.create.mockResolvedValue(
        makeExistingUser({
          appleUserId: 'apple-new',
          email: 'new@test.com',
          displayName: 'New User',
        }),
      );

      const result = await service.signInWithApple({
        identityToken: 'valid-token',
        displayName: 'New User',
      });

      expect(result.accessToken).toBe('jwt-access-token');
      expect(result.refreshToken).toBe('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
      expect(prisma.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          appleUserId: 'apple-new',
          email: 'new@test.com',
          displayName: 'New User',
        }),
      });
    });

    it('returns tokens for existing user', async () => {
      const service = createAuthService(prisma);
      (appleSignin.verifyIdToken as jest.Mock).mockResolvedValue({
        sub: 'apple-sub-123',
        email: 'test@example.com',
      });
      prisma.user.findUnique.mockResolvedValue(makeExistingUser());

      const result = await service.signInWithApple({
        identityToken: 'valid-token',
      });

      expect(result.accessToken).toBe('jwt-access-token');
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('links Apple ID to existing email account', async () => {
      const service = createAuthService(prisma);
      (appleSignin.verifyIdToken as jest.Mock).mockResolvedValue({
        sub: 'apple-new-sub',
        email: 'existing@test.com',
      });
      // First call: findUnique by appleUserId → null
      // Second call: findUnique by email → existing user without appleUserId
      prisma.user.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(
          makeExistingUser({ appleUserId: null, email: 'existing@test.com' }),
        );
      prisma.user.update.mockResolvedValue(
        makeExistingUser({ appleUserId: 'apple-new-sub' }),
      );

      const result = await service.signInWithApple({
        identityToken: 'valid-token',
      });

      expect(result.accessToken).toBe('jwt-access-token');
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: USER_ID },
        data: { appleUserId: 'apple-new-sub' },
      });
    });

    it('throws ConflictException when email already linked to another Apple account', async () => {
      const service = createAuthService(prisma);
      (appleSignin.verifyIdToken as jest.Mock).mockResolvedValue({
        sub: 'apple-different',
        email: 'taken@test.com',
      });
      prisma.user.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(
        makeExistingUser({
          appleUserId: 'apple-other',
          email: 'taken@test.com',
        }),
      );

      await expect(
        service.signInWithApple({ identityToken: 'valid-token' }),
      ).rejects.toThrow(ConflictException);
    });

    it('throws UnauthorizedException on invalid token', async () => {
      const service = createAuthService(prisma);
      (appleSignin.verifyIdToken as jest.Mock).mockRejectedValue(
        new Error('invalid'),
      );

      await expect(
        service.signInWithApple({ identityToken: 'bad-token' }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('creates user without email when Apple token has no email', async () => {
      const service = createAuthService(prisma);
      (appleSignin.verifyIdToken as jest.Mock).mockResolvedValue({
        sub: 'apple-no-email',
      });
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue(
        makeExistingUser({ email: null, appleUserId: 'apple-no-email' }),
      );

      const result = await service.signInWithApple({
        identityToken: 'valid-token',
      });

      expect(result.accessToken).toBe('jwt-access-token');
      expect(prisma.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          appleUserId: 'apple-no-email',
          email: null,
        }),
      });
    });
  });

  // ─── Sign in with Google ───────────────────────────────────────────────

  describe('signInWithGoogle', () => {
    it('throws UnauthorizedException when Google is not configured', async () => {
      const service = createAuthService(prisma); // no googleClientId

      await expect(
        service.signInWithGoogle({ idToken: 'google-token' }),
      ).rejects.toThrow(UnauthorizedException);
    });

    // Note: Full Google sign-in tests would require mocking OAuth2Client.verifyIdToken,
    // which is instantiated in the constructor. Testing the "not configured" path
    // validates the guard logic. Integration tests are better for the full flow.
  });

  // ─── Refresh Access Token ─────────────────────────────────────────────

  describe('refreshAccessToken', () => {
    const TOKEN = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    function makeToken(overrides: Record<string, unknown> = {}) {
      return {
        id: 'rt-1',
        userId: 'user-1',
        tokenHash: 'hashed',
        tokenFamily: 'aaaaaaaa',
        revokedAt: null,
        replacedById: null,
        chainId: null,
        expiresAt: new Date('2099-01-01'),
        deviceName: 'iPhone',
        user: makeExistingUser(),
        ...overrides,
      };
    }

    beforeEach(() => {
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);
      prisma.refreshToken.create.mockResolvedValue({ id: 'rt-2' });
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    });

    it('rotates: issues a successor in the same chain and records it on the old token', async () => {
      const service = createAuthService(prisma);
      prisma.refreshToken.findMany.mockResolvedValue([makeToken()]);

      const result = await service.refreshAccessToken({ refreshToken: TOKEN });

      expect(result.accessToken).toBe('jwt-access-token');
      expect(result.refreshToken).toBe(TOKEN);
      expect(prisma.refreshToken.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ chainId: 'rt-1' }),
        }),
      );
      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { id: 'rt-1', replacedById: null },
        data: { revokedAt: expect.any(Date), replacedById: 'rt-2' },
      });
    });

    it('keeps the chain id of an already rotated chain', async () => {
      const service = createAuthService(prisma);
      prisma.refreshToken.findMany.mockResolvedValue([
        makeToken({ chainId: 'rt-0' }),
      ]);

      await service.refreshAccessToken({ refreshToken: TOKEN });

      expect(prisma.refreshToken.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ chainId: 'rt-0' }),
        }),
      );
    });

    it('reissues when a rotated token comes back before its successor was used (lost response)', async () => {
      const service = createAuthService(prisma);
      const revokedAt = new Date('2026-12-24T09:00:00Z');
      prisma.refreshToken.findMany.mockResolvedValue([
        makeToken({ revokedAt, replacedById: 'rt-lost' }),
      ]);

      const result = await service.refreshAccessToken({ refreshToken: TOKEN });

      expect(result.accessToken).toBe('jwt-access-token');
      // The unused successor is dropped...
      expect(prisma.refreshToken.updateMany).toHaveBeenNthCalledWith(1, {
        where: { id: 'rt-lost', revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      });
      // ...and the old token now points at the new one, keeping its revocation time.
      expect(prisma.refreshToken.updateMany).toHaveBeenNthCalledWith(2, {
        where: { id: 'rt-1', replacedById: 'rt-lost' },
        data: { revokedAt, replacedById: 'rt-2' },
      });
    });

    it('revokes the whole sign-in when a rotated token comes back after its successor was used', async () => {
      const service = createAuthService(prisma);
      prisma.refreshToken.findMany.mockResolvedValue([
        makeToken({
          revokedAt: new Date(),
          replacedById: 'rt-used',
          chainId: 'rt-0',
        }),
      ]);
      prisma.refreshToken.updateMany
        .mockResolvedValueOnce({ count: 0 }) // successor already revoked (used)
        .mockResolvedValueOnce({ count: 3 });

      await expect(
        service.refreshAccessToken({ refreshToken: TOKEN }),
      ).rejects.toThrow(UnauthorizedException);

      expect(prisma.refreshToken.create).not.toHaveBeenCalled();
      expect(prisma.refreshToken.updateMany).toHaveBeenLastCalledWith({
        where: { OR: [{ id: 'rt-0' }, { chainId: 'rt-0' }], revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      });
    });

    it('rejects a token revoked by sign-out without touching anything', async () => {
      const service = createAuthService(prisma);
      prisma.refreshToken.findMany.mockResolvedValue([
        makeToken({ revokedAt: new Date() }),
      ]);

      await expect(
        service.refreshAccessToken({ refreshToken: TOKEN }),
      ).rejects.toThrow(UnauthorizedException);
      expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
    });

    it('decides again when a concurrent request rotated the token first', async () => {
      const service = createAuthService(prisma);
      prisma.refreshToken.findMany
        .mockResolvedValueOnce([makeToken()])
        .mockResolvedValueOnce([
          makeToken({ revokedAt: new Date(), replacedById: 'rt-other' }),
        ]);
      prisma.refreshToken.updateMany
        .mockResolvedValueOnce({ count: 0 }) // lost the race on rt-1
        .mockResolvedValue({ count: 1 });

      const result = await service.refreshAccessToken({ refreshToken: TOKEN });

      expect(result.accessToken).toBe('jwt-access-token');
      expect(prisma.refreshToken.findMany).toHaveBeenCalledTimes(2);
    });

    it('throws UnauthorizedException when no token matches', async () => {
      const service = createAuthService(prisma);
      prisma.refreshToken.findMany.mockResolvedValue([]);

      await expect(
        service.refreshAccessToken({ refreshToken: 'aaaaaaaa-invalid' }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('throws UnauthorizedException when bcrypt does not match', async () => {
      const service = createAuthService(prisma);
      prisma.refreshToken.findMany.mockResolvedValue([makeToken()]);
      (bcrypt.compare as jest.Mock).mockResolvedValue(false);

      await expect(
        service.refreshAccessToken({ refreshToken: 'aaaaaaaa-wrong-token' }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('looks up by tokenFamily (first 8 chars), revoked tokens included', async () => {
      const service = createAuthService(prisma);
      prisma.refreshToken.findMany.mockResolvedValue([]);

      await expect(
        service.refreshAccessToken({ refreshToken: '12345678-rest-of-token' }),
      ).rejects.toThrow(UnauthorizedException);

      expect(prisma.refreshToken.findMany).toHaveBeenCalledWith({
        where: { tokenFamily: '12345678', expiresAt: { gt: expect.any(Date) } },
        include: { user: true },
      });
    });
  });

  // ─── Logout ────────────────────────────────────────────────────────────

  describe('logout', () => {
    it('revokes the matching refresh token', async () => {
      const service = createAuthService(prisma);
      prisma.refreshToken.findMany.mockResolvedValue([
        {
          id: 'rt-1',
          tokenHash: 'hashed',
          tokenFamily: 'aaaaaaaa',
          revokedAt: null,
        },
      ]);
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);

      await service.logout('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');

      expect(prisma.refreshToken.update).toHaveBeenCalledWith({
        where: { id: 'rt-1' },
        data: { revokedAt: expect.any(Date) },
      });
    });

    it('does nothing when token not found (no error)', async () => {
      const service = createAuthService(prisma);
      prisma.refreshToken.findMany.mockResolvedValue([]);

      // Should not throw
      await expect(
        service.logout('aaaaaaaa-not-found'),
      ).resolves.toBeUndefined();
    });
  });

  // ─── Delete Account ───────────────────────────────────────────────────

  describe('deleteAccount', () => {
    it('deletes the user', async () => {
      const service = createAuthService(prisma);
      prisma.user.delete.mockResolvedValue({});

      await service.deleteAccount(USER_ID);

      expect(prisma.user.delete).toHaveBeenCalledWith({
        where: { id: USER_ID },
      });
    });

    it('deletes every workout photo object of the user', async () => {
      const storage = createMockStorageService();
      const service = createAuthService(prisma, { storage });
      prisma.user.delete.mockResolvedValue({});

      await service.deleteAccount(USER_ID);

      expect(storage.deletePrefix).toHaveBeenCalledWith(`photos/${USER_ID}/`);
    });

    it('still succeeds when photo storage cleanup fails', async () => {
      const storage = createMockStorageService();
      storage.deletePrefix.mockRejectedValue(new Error('S3 down'));
      const service = createAuthService(prisma, { storage });
      prisma.user.delete.mockResolvedValue({});

      await expect(service.deleteAccount(USER_ID)).resolves.toBeUndefined();
      expect(prisma.user.delete).toHaveBeenCalled();
    });
  });

  // ─── Get User Profile ─────────────────────────────────────────────────

  describe('getUserProfile', () => {
    it('returns profile with hasApple/hasGoogle flags', async () => {
      const service = createAuthService(prisma);
      prisma.user.findUnique.mockResolvedValue({
        id: USER_ID,
        email: 'test@example.com',
        displayName: 'Test User',
        appleUserId: 'apple-123',
        googleUserId: null,
        createdAt: new Date(),
      });

      const result = await service.getUserProfile(USER_ID);

      expect(result.hasApple).toBe(true);
      expect(result.hasGoogle).toBe(false);
      expect(result.appleUserId).toBeUndefined();
      expect(result.googleUserId).toBeUndefined();
    });

    it('throws UnauthorizedException when user not found', async () => {
      const service = createAuthService(prisma);
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(service.getUserProfile(USER_ID)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('includes isPro in the selected fields', async () => {
      const service = createAuthService(prisma);
      prisma.user.findUnique.mockResolvedValue({
        id: USER_ID,
        email: 'test@example.com',
        displayName: 'Test User',
        appleUserId: 'apple-123',
        googleUserId: null,
        isPro: true,
        createdAt: new Date(),
      });

      const result = await service.getUserProfile(USER_ID);

      expect(result.isPro).toBe(true);
      expect(prisma.user.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.objectContaining({ isPro: true }),
        }),
      );
    });
  });
});
