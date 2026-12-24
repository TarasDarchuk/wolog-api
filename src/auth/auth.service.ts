import {
  Injectable,
  Logger,
  UnauthorizedException,
  ConflictException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as appleSignin from 'apple-signin-auth';
import { OAuth2Client } from 'google-auth-library';
import * as bcrypt from 'bcrypt';
import { computeAccess } from '../subscriptions/access.js';
import { cohortToApi } from '../subscriptions/subscriptions.service.js';
import { v4 as uuidv4 } from 'uuid';
import { PrismaService } from '../prisma/prisma.service.js';
import { StorageService, photoPrefix } from '../storage/storage.service.js';
import {
  TRAINING_PROFILE_SELECT,
  toApiTrainingProfile,
} from '../users/training-profile.service.js';
import {
  AppleAuthDto,
  GoogleAuthDto,
  RefreshTokenDto,
  AuthResponseDto,
} from './dto/auth.dto.js';

/** The token was rotated by a concurrent request between read and write. */
class RotationRaceError extends Error {}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private googleClient: OAuth2Client | null = null;

  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
    private configService: ConfigService,
    private storage: StorageService,
  ) {
    if (this.googleAudiences().length > 0) {
      this.googleClient = new OAuth2Client(this.googleAudiences()[0]);
    }
  }

  /**
   * Accepted Google `aud` values. The iOS app's tokens carry the iOS client
   * id (GOOGLE_CLIENT_ID); the web consent screen's GSI tokens carry the web
   * client id (GOOGLE_WEB_CLIENT_ID). Verify against both so either origin
   * resolves to the same user.
   */
  private googleAudiences(): string[] {
    return [
      this.configService.get<string>('GOOGLE_CLIENT_ID'),
      this.configService.get<string>('GOOGLE_WEB_CLIENT_ID'),
    ].filter((id): id is string => !!id);
  }

  /**
   * App bundle IDs accepted for Sign in with Apple. `APPLE_CLIENT_ID` may be a
   * comma-separated list (e.g. release + dev bundle IDs on the dev server).
   */
  appleAppAudiences(): string[] {
    return (this.configService.get<string>('APPLE_CLIENT_ID') ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter((id) => !!id);
  }

  /**
   * Every accepted Sign in with Apple `aud`: the app bundle IDs plus the web
   * Services ID (`APPLE_WEB_CLIENT_ID`) used by the web app and the OAuth
   * consent screen.
   */
  appleAudiences(): string[] {
    return [
      ...this.appleAppAudiences(),
      this.configService.get<string>('APPLE_WEB_CLIENT_ID'),
    ].filter((id): id is string => !!id);
  }

  async signInWithApple(dto: AppleAuthDto): Promise<AuthResponseDto> {
    const user = await this.findOrCreateAppleUser(
      dto.identityToken,
      this.appleAudiences(),
      dto.displayName,
    );
    return this.generateTokens(user.id, user.email, dto.deviceName);
  }

  /**
   * Verifies an Apple identity token against the given audiences (app bundle
   * ID and/or web Services ID) and returns the matching user, creating or
   * linking one if needed. Used by both app sign-in and the OAuth consent
   * screen.
   */
  async findOrCreateAppleUser(
    identityToken: string,
    audiences: string[],
    displayName?: string,
  ) {
    let applePayload: { sub: string; email?: string };

    try {
      applePayload = await appleSignin.verifyIdToken(identityToken, {
        audience: audiences,
      });
    } catch {
      throw new UnauthorizedException('Invalid Apple identity token');
    }

    const { sub: appleUserId, email } = applePayload;

    let user = await this.prisma.user.findUnique({
      where: { appleUserId },
    });

    if (!user && email) {
      const existingByEmail = await this.prisma.user.findUnique({
        where: { email },
      });
      if (existingByEmail) {
        if (existingByEmail.appleUserId) {
          throw new ConflictException(
            'Email already linked to another Apple account',
          );
        }
        user = await this.prisma.user.update({
          where: { id: existingByEmail.id },
          data: { appleUserId },
        });
      }
    }

    if (!user) {
      user = await this.prisma.user.create({
        data: {
          appleUserId,
          email: email || null,
          displayName: displayName || null,
        },
      });
    }

    return user;
  }

  async signInWithGoogle(dto: GoogleAuthDto): Promise<AuthResponseDto> {
    const user = await this.findOrCreateGoogleUser(dto.idToken);
    return this.generateTokens(user.id, user.email, dto.deviceName);
  }

  /**
   * Verifies a Google ID token and returns the matching user, creating or
   * linking one if needed. Used by both app sign-in and the OAuth consent
   * screen.
   */
  async findOrCreateGoogleUser(idToken: string) {
    if (!this.googleClient) {
      throw new UnauthorizedException('Google Sign-In is not configured');
    }

    let googlePayload: { sub: string; email?: string; name?: string };

    try {
      const ticket = await this.googleClient.verifyIdToken({
        idToken,
        audience: this.googleAudiences(),
      });
      const payload = ticket.getPayload();
      if (!payload?.sub) {
        throw new Error('No subject in token');
      }
      googlePayload = {
        sub: payload.sub,
        email: payload.email,
        name: payload.name,
      };
    } catch {
      throw new UnauthorizedException('Invalid Google ID token');
    }

    const { sub: googleUserId, email, name } = googlePayload;

    let user = await this.prisma.user.findUnique({
      where: { googleUserId },
    });

    if (!user && email) {
      const existingByEmail = await this.prisma.user.findUnique({
        where: { email },
      });
      if (existingByEmail) {
        if (existingByEmail.googleUserId) {
          throw new ConflictException(
            'Email already linked to another Google account',
          );
        }
        user = await this.prisma.user.update({
          where: { id: existingByEmail.id },
          data: { googleUserId },
        });
      }
    }

    if (!user) {
      user = await this.prisma.user.create({
        data: {
          googleUserId,
          email: email || null,
          displayName: name || null,
        },
      });
    }

    return user;
  }

  /**
   * Rotates the refresh token (OAuth 2.0 Security BCP): each refresh revokes
   * the presented token and issues a successor.
   * - A rotated token whose successor was never used is accepted again: the
   *   response carrying the successor never reached the app (it went to the
   *   background mid-request, the network dropped). Without this the app is
   *   left with a revoked token and signed out on its next refresh.
   * - A rotated token whose successor was used is a replayed (possibly stolen)
   *   token: the whole sign-in chain is revoked.
   */
  async refreshAccessToken(
    dto: RefreshTokenDto,
    isRetry = false,
  ): Promise<AuthResponseDto> {
    // Lookup key: the first 8 chars of the token (named tokenFamily).
    const tokenFamily = dto.refreshToken.substring(0, 8);
    const candidates = await this.prisma.refreshToken.findMany({
      where: { tokenFamily, expiresAt: { gt: new Date() } },
      include: { user: true },
    });

    let matchedToken: (typeof candidates)[0] | null = null;
    for (const token of candidates) {
      const isMatch = await bcrypt.compare(dto.refreshToken, token.tokenHash);
      if (isMatch) {
        matchedToken = token;
        break;
      }
    }

    if (!matchedToken) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }
    // Revoked without a successor: signed out.
    if (matchedToken.revokedAt && !matchedToken.replacedById) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    let rawRefreshToken: string | null;
    try {
      rawRefreshToken = await this.rotate(matchedToken);
    } catch (error) {
      // Another request rotated the same token at the same moment: decide
      // again against what it wrote.
      if (error instanceof RotationRaceError && !isRetry) {
        return this.refreshAccessToken(dto, true);
      }
      throw error;
    }

    if (!rawRefreshToken) {
      const chainId = matchedToken.chainId ?? matchedToken.id;
      await this.prisma.refreshToken.updateMany({
        where: { OR: [{ id: chainId }, { chainId }], revokedAt: null },
        data: { revokedAt: new Date() },
      });
      this.logger.warn(
        `Refresh token reuse for user ${matchedToken.userId}: its successor was already used — sign-in revoked`,
      );
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    if (matchedToken.revokedAt) {
      this.logger.log(
        `Refresh token of user ${matchedToken.userId} presented again before its successor was used — reissued`,
      );
    }
    return this.authResponse(matchedToken.user, rawRefreshToken);
  }

  /**
   * Issues the successor of `parent` and records it. Returns the raw token, or
   * null when `parent` was rotated before and its successor has been used.
   */
  private async rotate(parent: {
    id: string;
    userId: string;
    deviceName: string | null;
    revokedAt: Date | null;
    replacedById: string | null;
    chainId: string | null;
  }): Promise<string | null> {
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      if (parent.replacedById) {
        // Only while the earlier successor is unused; it is dropped.
        const freed = await tx.refreshToken.updateMany({
          where: { id: parent.replacedById, revokedAt: null },
          data: { revokedAt: now },
        });
        if (freed.count === 0) return null;
      }
      const { rawRefreshToken, id } = await this.createRefreshToken(
        tx,
        parent.userId,
        parent.deviceName ?? undefined,
        parent.chainId ?? parent.id,
      );
      const moved = await tx.refreshToken.updateMany({
        where: { id: parent.id, replacedById: parent.replacedById },
        data: { revokedAt: parent.revokedAt ?? now, replacedById: id },
      });
      if (moved.count === 0) throw new RotationRaceError();
      return rawRefreshToken;
    });
  }

  async logout(refreshToken: string): Promise<void> {
    const tokenFamily = refreshToken.substring(0, 8);
    const candidates = await this.prisma.refreshToken.findMany({
      where: { tokenFamily, revokedAt: null },
    });

    for (const token of candidates) {
      const isMatch = await bcrypt.compare(refreshToken, token.tokenHash);
      if (isMatch) {
        await this.prisma.refreshToken.update({
          where: { id: token.id },
          data: { revokedAt: new Date() },
        });
        return;
      }
    }
  }

  async deleteAccount(userId: string): Promise<void> {
    await this.prisma.user.delete({ where: { id: userId } });

    // Rows are gone (cascade); remove the photo bytes too. A storage failure
    // must not fail the account deletion — log it for manual cleanup.
    try {
      await this.storage.deletePrefix(photoPrefix(userId));
    } catch (error) {
      this.logger.error(
        `Failed to delete workout photos of deleted user ${userId}`,
        error,
      );
    }
  }

  async getUserProfile(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        displayName: true,
        appleUserId: true,
        googleUserId: true,
        isPro: true,
        proExpiresAt: true,
        paywallCohort: true,
        createdAt: true,
        trainingProfile: { select: TRAINING_PROFILE_SELECT },
      },
    });
    if (!user) throw new UnauthorizedException('User not found');
    return {
      ...user,
      paywallCohort: cohortToApi(user.paywallCohort),
      access: computeAccess(user),
      trainingProfile: toApiTrainingProfile(user.trainingProfile),
      hasApple: !!user.appleUserId,
      hasGoogle: !!user.googleUserId,
      appleUserId: undefined,
      googleUserId: undefined,
    };
  }

  private async generateTokens(
    userId: string,
    email: string | null,
    deviceName?: string,
  ): Promise<AuthResponseDto> {
    const { rawRefreshToken } = await this.createRefreshToken(
      this.prisma,
      userId,
      deviceName,
    );
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
    });
    return this.authResponse(user, rawRefreshToken, email);
  }

  /** Stores a new refresh token (hashed) and returns it raw with its row id. */
  private async createRefreshToken(
    db: Pick<PrismaService, 'refreshToken'>,
    userId: string,
    deviceName?: string,
    chainId?: string,
  ): Promise<{ rawRefreshToken: string; id: string }> {
    const rawRefreshToken = uuidv4();
    const tokenFamily = rawRefreshToken.substring(0, 8);
    const tokenHash = await bcrypt.hash(rawRefreshToken, 10);
    const refreshExpiryDays = this.configService.get<number>(
      'JWT_REFRESH_EXPIRY_DAYS',
      30,
    );
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + refreshExpiryDays);

    const row = await db.refreshToken.create({
      data: {
        userId,
        tokenHash,
        tokenFamily,
        deviceName: deviceName || null,
        expiresAt,
        chainId: chainId ?? null,
      },
      select: { id: true },
    });
    return { rawRefreshToken, id: row.id };
  }

  private authResponse(
    user: { id: string; email: string | null; displayName: string | null },
    rawRefreshToken: string,
    jwtEmail: string | null = user.email,
  ): AuthResponseDto {
    const accessToken = this.jwtService.sign(
      { sub: user.id, email: jwtEmail },
      { expiresIn: this.configService.get('JWT_ACCESS_EXPIRY', '15m') },
    );
    return {
      accessToken,
      refreshToken: rawRefreshToken,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
      },
    };
  }
}
