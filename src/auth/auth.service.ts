import { Injectable, UnauthorizedException } from '@nestjs/common';
import { UserService } from 'src/user/user.service';
import * as bcrypt from 'bcrypt';
import { JwtService, JwtSignOptions } from '@nestjs/jwt';
import { AuthJwtPayload } from './types/auth-jwtPayload';
import { ConfigService } from '@nestjs/config';
import { CreateUserDto } from 'src/user/dto/create-user.dto';
import { EmailEngagementService } from 'src/engagement/email-engagement.service';

@Injectable()
export class AuthService {
  constructor(
    private readonly userService: UserService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly engagement: EmailEngagementService,
  ) {}

  async validateUser(email: string, password: string) {
    const user = await this.userService.findByEmail(email);
    if (!user) throw new UnauthorizedException('User not found');

    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) throw new UnauthorizedException('Invalid credentials');

    const withRole = await this.userService.syncAdminRole(user);

    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { password_hash, ...result } = user;
    return { ...result, role: withRole.role };
  }

  async login(userId: string) {
    const user = await this.userService.findOne(userId);
    const payload: AuthJwtPayload = { sub: userId, role: user.role ?? 'user' };

    const token = this.jwtService.sign(payload);

    const refreshOptions: JwtSignOptions = {
      secret: this.configService.getOrThrow<string>('jwt.secretRefresh'),
      expiresIn: '30d',
    };

    const refreshToken = this.jwtService.sign(payload, refreshOptions);

    // Login, refresh and Google callback all land here.
    void this.engagement.recordActivity(userId);

    return { id: userId, token, refreshToken };
  }

  refreshToken(userId: string) {
    return this.login(userId);
  }

  /**
   * Cold-open bootstrap: validate access cookie, or refresh, then return profile
   * in a single round trip so the SPA does not do profile → 401 → refresh → profile.
   */
  async resolveSession(accessToken?: string, refreshToken?: string) {
    let userId: string | null = null;
    let issuedAccess: string | null = null;
    let issuedRefresh: string | null = null;

    if (accessToken) {
      try {
        const payload = this.jwtService.verify<AuthJwtPayload>(accessToken);
        userId = String(payload.sub);
      } catch {
        userId = null;
      }
    }

    if (!userId && refreshToken) {
      try {
        const payload = this.jwtService.verify<AuthJwtPayload>(refreshToken, {
          secret: this.configService.getOrThrow<string>('jwt.secretRefresh'),
        });
        userId = String(payload.sub);
        const tokens = await this.login(userId);
        issuedAccess = tokens.token;
        issuedRefresh = tokens.refreshToken;
      } catch {
        throw new UnauthorizedException('Session expired');
      }
    }

    if (!userId) {
      throw new UnauthorizedException('Not authenticated');
    }

    // Cold open with a still-valid access cookie never hits login().
    if (!issuedAccess) void this.engagement.recordActivity(userId);

    const profile = await this.userService.findOne(userId);
    return {
      profile,
      accessToken: issuedAccess,
      refreshToken: issuedRefresh,
    };
  }

  async validateGoogleUser(googleUser: CreateUserDto) {
    let user = await this.userService.findByEmail(googleUser.email);
    if (!user) user = await this.userService.create(googleUser);
    const withRole = await this.userService.syncAdminRole(user);
    return this.userService.findOne(withRole.id);
  }
}
