import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import * as bcrypt from 'bcrypt';
import { randomUUID } from 'crypto';
import { Model } from 'mongoose';
import { RateLimiter } from '../common/rate-limiter';
import { StorageService } from '../common/storage.service';
import { APP_CONFIG, AppConfig } from '../config';
import { ImagesService } from '../images/images.service';
import { LiveService } from '../live/live.service';
import { PushService } from '../push/push.service';
import { UserDocument } from '../users/user.schema';
import { Profile, toProfile, UsersService } from '../users/users.service';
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

const HASH_ROUNDS = 10;
const LAST_USED_EVERY_MS = 5 * 60_000;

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

@Injectable()
export class AuthService implements OnModuleInit {
  /** Compared against when the username does not exist, so both cases take equally long. */
  private readonly unusedHash = bcrypt.hash('nobody has this', HASH_ROUNDS);
  /**
   * Wrong passwords per account, from any address. The limit per address is in the
   * controller; this one stops many computers from guessing together.
   */
  private readonly wrongTries = new RateLimiter(30, 15 * 60_000);

  constructor(
    @InjectModel(SignIn.name) private readonly signIns: Model<SignIn>,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly users: UsersService,
    private readonly images: ImagesService,
    private readonly storage: StorageService,
    private readonly live: LiveService,
    private readonly push: PushService,
    private readonly jwt: JwtService,
  ) {}

  async onModuleInit() {
    await this.signIns.init();
  }

  async register(dto: RegisterDto, avatar?: Buffer, userAgent?: string) {
    this.mustBeStrong(dto.password, dto.username);
    // In a message, @everyone means everybody in the room.
    if (dto.username.toLowerCase() === 'everyone') {
      throw new ConflictException('That username is already taken');
    }
    if (avatar) this.images.checkType(avatar);
    await this.storage.needRoomForText();

    const recoveryCode = newRecoveryCode();
    const user = await this.users.create({
      username: dto.username,
      password: await bcrypt.hash(dto.password, HASH_ROUNDS),
      recovery: hashRecoveryCode(recoveryCode),
    });
    if (avatar) user.avatar = await this.changeAvatar(user, avatar);
    return { ...(await this.signIn(user, userAgent)), recoveryCode };
  }

  async login(dto: LoginDto, userAgent?: string): Promise<SignedIn> {
    const key = this.mayTry(dto.username);
    const user = await this.users.findWithSecrets(dto.username);
    const matches = await bcrypt.compare(
      dto.password,
      user?.password ?? (await this.unusedHash),
    );
    if (!user || !matches) {
      this.wrongTries.allow(key);
      throw new UnauthorizedException('Wrong username or password');
    }
    return this.signIn(user, userAgent);
  }

  /** Sets a new password with the recovery code, which is then replaced by a new one. */
  async recover(dto: RecoverDto, userAgent?: string) {
    const key = this.mayTry(dto.username);
    const user = await this.users.findWithSecrets(dto.username);
    if (
      !user?.recovery ||
      !sameHash(user.recovery, hashRecoveryCode(dto.code))
    ) {
      this.wrongTries.allow(key);
      throw new UnauthorizedException('Wrong username or recovery code');
    }
    this.mustBeStrong(dto.password, user.username);
    const recoveryCode = newRecoveryCode();
    await this.users.setSecrets(user.id, {
      password: await bcrypt.hash(dto.password, HASH_ROUNDS),
      recovery: hashRecoveryCode(recoveryCode),
    });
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

  /** Throws unless this is the person's current password. */
  async confirm(user: UserDocument, password: string) {
    const key = this.mayTry(user.username);
    const { password: hash } = (await this.users.findWithSecrets(
      user.username,
    ))!;
    if (!(await bcrypt.compare(password, hash))) {
      this.wrongTries.allow(key);
      // Not 401: that would mean the sign-in itself has ended.
      throw new ForbiddenException('That is not your current password');
    }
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
    if (!signIn || !user) throw signInAgain();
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
    const id = await this.images.upload(data, user.username);
    await this.images.claim(id, user.username);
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

  private mayTry(username: string): string {
    const key = username.toLowerCase();
    if (this.wrongTries.isFull(key)) {
      throw new HttpException(
        'Too many tries. Please wait a few minutes.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return key;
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

const signInAgain = () => new UnauthorizedException('Please sign in again');
