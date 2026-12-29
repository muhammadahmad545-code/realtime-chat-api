import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import * as bcrypt from 'bcrypt';
import { randomUUID } from 'crypto';
import type { Request } from 'express';
import { Model } from 'mongoose';
import { hiddenNetwork } from '../common/address';
import { RateLimiter, tooFast } from '../common/rate-limiter';
import { StorageService } from '../common/storage.service';
import { UsageService } from '../common/usage.service';
import { APP_CONFIG, AppConfig } from '../config';
import { ImagesService } from '../images/images.service';
import { LiveService } from '../live/live.service';
import { PushService } from '../push/push.service';
import { UserDocument } from '../users/user.schema';
import {
  isReserved,
  Profile,
  toProfile,
  UsersService,
} from '../users/users.service';
import {
  ChangePasswordDto,
  LoginDto,
  RecoverDto,
  RegisterDto,
} from './auth.dto';
import {
  hashRecoveryCode,
  newRecoveryCode,
  sameHash,
  weakness,
} from './passwords';
import { deviceName, SignIn } from './session.schema';
import { newSecret, stepOf } from './totp';

const HASH_ROUNDS = 10;
const LAST_USED_EVERY_MS = 5 * 60_000;
const QUARTER_MS = 15 * 60_000;

export interface Session {
  id: string;
  user: UserDocument;
  /** When the sign-in ends, in milliseconds. */
  expiresAt: number;
}
interface SignedIn {
  access_token: string;
  user: Profile;
}

/** Only said to someone who proved that it is their account. */
function mustBeOpen(user: UserDocument) {
  if (!user.lockedAt) return;
  throw new ForbiddenException(
    'The owner of this website has locked your account, so you cannot sign in',
  );
}

@Injectable()
export class AuthService implements OnModuleInit {
  /** Compared against when the username does not exist, so both cases take equally long. */
  private readonly unusedHash = bcrypt.hash('nobody has this', HASH_ROUNDS);
  /**
   * Wrong tries per account. The limit per address is in the controller and is much
   * lower than the first of these, so that one person cannot keep another one out.
   */
  private readonly wrong = {
    /** From any address: stops many computers from guessing a password together. */
    passwords: new RateLimiter(100, QUARTER_MS),
    /** Only someone who knows the password gets this far. */
    codes: new RateLimiter(10, QUARTER_MS),
    /** By people who are signed in already. */
    own: new RateLimiter(30, QUARTER_MS),
  };

  constructor(
    @InjectModel(SignIn.name) private readonly signIns: Model<SignIn>,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly users: UsersService,
    private readonly images: ImagesService,
    private readonly storage: StorageService,
    private readonly usage: UsageService,
    private readonly live: LiveService,
    private readonly push: PushService,
    private readonly jwt: JwtService,
  ) {}

  async onModuleInit() {
    await this.signIns.init();
  }

  async register(
    dto: RegisterDto,
    from: Pick<Request, 'ip'>,
    avatar?: Buffer,
    userAgent?: string,
  ) {
    this.mustBeStrong(dto.password, dto.username);
    if (isReserved(dto.username)) {
      throw new ConflictException('That username is already taken');
    }
    if (avatar) this.images.checkType(avatar);
    await this.storage.needRoomForText();
    const madeFrom = hiddenNetwork(from, this.config.jwtSecret);
    const today = `accounts network ${madeFrom}`;
    if (!(await this.usage.spend(today, 1, this.config.authAttempts))) {
      throw tooFast(
        'Too many new accounts from your network today. Please try again tomorrow.',
      );
    }
    const recoveryCode = newRecoveryCode();
    const user = await this.users
      .create({
        username: dto.username,
        password: await bcrypt.hash(dto.password, HASH_ROUNDS),
        recovery: hashRecoveryCode(recoveryCode),
        madeFrom,
      })
      .catch(async (error) => {
        await this.usage.giveBack(today, 1);
        throw error;
      });
    if (avatar) user.avatar = await this.changeAvatar(user, avatar);
    return { ...(await this.signIn(user, userAgent)), recoveryCode };
  }

  async login(
    dto: LoginDto,
    userAgent?: string,
  ): Promise<SignedIn | { needsCode: true }> {
    const { passwords, codes } = this.wrong;
    const name = dto.username.toLowerCase();
    this.mayTry(passwords, name);
    const user = await this.users.findWithSecrets(dto.username);
    const matches = await bcrypt.compare(
      dto.password,
      user?.password ?? (await this.unusedHash),
    );
    if (!user || !matches) {
      throw new UnauthorizedException('Wrong username or password');
    }
    passwords.giveBack(name);
    mustBeOpen(user);
    if (user.twoStep) {
      if (!dto.code) return { needsCode: true };
      this.mayTry(codes, name);
      if (!(await this.takesCode(user.id, user.twoStep, dto.code))) {
        throw new UnauthorizedException(WRONG_CODE);
      }
      codes.giveBack(name);
    }
    return this.signIn(user, userAgent);
  }

  /**
   * Sets a new password with the recovery code, which is then replaced by a new one. The
   * code is too long to be guessed, so wrong ones never keep the owner out.
   */
  async recover(dto: RecoverDto, userAgent?: string) {
    const user = await this.users.findWithSecrets(dto.username);
    const wrong = () =>
      new UnauthorizedException('Wrong username or recovery code');
    if (
      !user?.recovery ||
      !sameHash(user.recovery, hashRecoveryCode(dto.code))
    ) {
      throw wrong();
    }
    mustBeOpen(user);
    this.mustBeStrong(dto.password, user.username);
    const recoveryCode = newRecoveryCode();
    const secrets = {
      password: await bcrypt.hash(dto.password, HASH_ROUNDS),
      recovery: hashRecoveryCode(recoveryCode),
      // The phone with the authenticator may be what they lost.
      twoStep: null,
      twoStepNew: null,
    };
    // A code works once, also when it is sent several times at the same moment.
    if (!(await this.users.setSecrets(user.id, secrets, user.recovery))) {
      throw wrong();
    }
    await this.endSessions(user.id);
    return { ...(await this.signIn(user, userAgent)), recoveryCode };
  }

  /** Every other device has to sign in again. */
  async changePassword(session: Session, dto: ChangePasswordDto) {
    await this.confirm(session.user, dto.password);
    this.mustBeStrong(dto.newPassword, session.user.username);
    await this.users.setSecrets(session.user.id, {
      password: await bcrypt.hash(dto.newPassword, HASH_ROUNDS),
    });
    await this.endSessions(session.user.id, session.id);
  }

  async replaceRecoveryCode(user: UserDocument, password: string) {
    await this.confirm(user, password);
    const recoveryCode = newRecoveryCode();
    await this.users.setSecrets(user.id, {
      recovery: hashRecoveryCode(recoveryCode),
    });
    return { recoveryCode };
  }

  // ---- A second step when signing in ----

  /** A new secret for the authenticator app. It counts after the first right code. */
  async startTwoStep(user: UserDocument, password: string) {
    await this.confirm(user, password);
    if (await this.users.usesTwoSteps(user.id)) {
      throw new ConflictException('Two-step sign-in is already on');
    }
    const secret = newSecret();
    await this.users.setSecrets(user.id, {
      twoStepNew: secret,
      // Codes of an earlier secret say nothing about this one.
      twoStepUsed: null,
    });
    const label = encodeURIComponent(`Realtime Chat:${user.username}`);
    const issuer = encodeURIComponent('Realtime Chat');
    return {
      secret,
      address: `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}`,
    };
  }

  async confirmTwoStep(user: UserDocument, code: string) {
    const { own } = this.wrong;
    this.mayTry(own, user.id);
    const { twoStepNew } = (await this.users.findWithSecrets(user.username))!;
    if (!twoStepNew) {
      own.giveBack(user.id);
      throw new BadRequestException('Please start again with your password');
    }
    if (!(await this.takesCode(user.id, twoStepNew, code))) {
      throw new BadRequestException(WRONG_CODE);
    }
    own.giveBack(user.id);
    await this.users.setSecrets(user.id, {
      twoStep: twoStepNew,
      twoStepNew: null,
    });
  }

  async stopTwoStep(user: UserDocument, password: string) {
    await this.confirm(user, password);
    await this.users.setSecrets(user.id, { twoStep: null, twoStepNew: null });
  }

  private async takesCode(id: string, secret: string, code: string) {
    const step = stepOf(secret, code);
    return step !== null && (await this.users.useStep(id, step));
  }

  /** Throws unless this is the person's current password. */
  async confirm(user: UserDocument, password: string) {
    const { own } = this.wrong;
    this.mayTry(own, user.id);
    const { password: hash } = (await this.users.findWithSecrets(
      user.username,
    ))!;
    if (!(await bcrypt.compare(password, hash))) {
      // Not 401: that would mean the sign-in itself has ended.
      throw new ForbiddenException('Your current password is wrong');
    }
    own.giveBack(user.id);
  }

  /**
   * Checks a token and loads its user. Used by the REST API and by the live connection.
   * Only a bad token gives an UnauthorizedException, never a problem with the database:
   * the website would sign everybody out.
   */
  async verify(token: unknown): Promise<Session> {
    const content = await this.jwt
      .verifyAsync<{ sub: string; sid: string; exp: number }>(String(token))
      .catch(() => null);
    if (!content) throw signInAgain();
    const { sub, sid, exp } = content;
    const [signIn, user] = await Promise.all([
      this.signIns.findOne({ _id: String(sid), userId: sub }),
      this.users.findById(sub),
    ]);
    if (!signIn || !user || user.leaving || user.lockedAt) throw signInAgain();
    if (Date.now() - signIn.lastUsedAt.getTime() > LAST_USED_EVERY_MS) {
      await this.signIns.updateOne(
        { _id: sid },
        { $set: { lastUsedAt: new Date() } },
      );
    }
    return { id: sid, user, expiresAt: exp * 1000 };
  }

  async isSignedIn(sessionId: string): Promise<boolean> {
    return !!(await this.signIns.exists({ _id: sessionId }));
  }

  async sessions(session: Session) {
    const found = await this.signIns
      .find({ userId: session.user.id })
      .sort({ lastUsedAt: -1 });
    return found.map((signIn) => ({
      id: signIn._id,
      device: signIn.device,
      createdAt: signIn.createdAt.toISOString(),
      lastUsedAt: signIn.lastUsedAt.toISOString(),
      current: signIn._id === session.id,
    }));
  }

  async endSession(userId: string, id: string) {
    const { deletedCount } = await this.signIns.deleteOne({ _id: id, userId });
    if (!deletedCount) return;
    this.live.endSession(id);
    await this.push.forgetSessions([id]);
  }

  /** Ends all of someone's sign-ins, apart from one if given. */
  async endSessions(userId: string, except?: string) {
    const ended = await this.signIns.find({ userId, _id: { $ne: except } });
    const ids = ended.map((signIn) => signIn._id);
    await this.signIns.deleteMany({ _id: { $in: ids } });
    ids.forEach((id) => this.live.endSession(id));
    await this.push.forgetSessions(ids);
  }

  async changeAvatar(user: UserDocument, data: Buffer): Promise<string> {
    const id = await this.images.uploadToKeep(data, user.username);
    const old = await this.users.setAvatar(user.id, id);
    if (old) await this.images.remove([old]);
    return id;
  }

  async removeAvatar(user: UserDocument) {
    const old = await this.users.setAvatar(user.id, null);
    if (old) await this.images.remove([old]);
  }

  private mustBeStrong(password: string, username: string) {
    const problem = weakness(password, username);
    if (problem) throw new BadRequestException(problem);
  }

  /**
   * Every try counts before it is looked at, or many at the same moment would all get
   * past the limit. A right one is given back.
   */
  private mayTry(limit: RateLimiter, key: string) {
    limit.check(key, 'Too many tries. Please wait a few minutes.');
  }

  private async signIn(
    user: UserDocument,
    userAgent?: string,
  ): Promise<SignedIn> {
    const now = Date.now();
    const signIn = await this.signIns.create({
      _id: randomUUID(),
      userId: user.id,
      device: deviceName(userAgent),
      createdAt: new Date(now),
      lastUsedAt: new Date(now),
      expiresAt: new Date(now + this.config.sessionSeconds * 1000),
    });
    return {
      access_token: this.jwt.sign({ sub: user.id, sid: signIn._id }),
      user: toProfile(user),
    };
  }
}

const WRONG_CODE =
  'This code is wrong or was already used. Wait for the next code in your app.';
const signInAgain = () => new UnauthorizedException('Please sign in again');
