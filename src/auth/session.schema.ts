import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/** One sign-in on one device. A token only works while its session exists. */
@Schema({ collection: 'sessions', versionKey: false })
export class SignIn {
  /** A random UUID, also written in the token. */
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ required: true, index: true })
  userId: string;

  /** Such as "Chrome on Windows". */
  @Prop({ required: true })
  device: string;

  @Prop({ required: true })
  createdAt: Date;

  @Prop({ required: true })
  lastUsedAt: Date;

  /** MongoDB removes it by itself after this moment. */
  @Prop({ type: Date, required: true, expires: 0 })
  expiresAt: Date;
}
export const SignInSchema = SchemaFactory.createForClass(SignIn);

/** A readable name for a browser, from the text it sends about itself. */
export function deviceName(userAgent = ''): string {
  const first = (names: [RegExp, string][]) =>
    names.find(([pattern]) => pattern.test(userAgent))?.[1];
  const browser = first([
    [/Edg/, 'Edge'],
    [/OPR|Opera/, 'Opera'],
    [/SamsungBrowser/, 'Samsung Internet'],
    [/Firefox|FxiOS/, 'Firefox'],
    [/Chrome|CriOS/, 'Chrome'],
    [/Safari/, 'Safari'],
  ]);
  const system = first([
    [/Android/, 'Android'],
    [/iPhone/, 'iPhone'],
    [/iPad/, 'iPad'],
    [/Windows/, 'Windows'],
    [/Mac OS/, 'Mac'],
    [/CrOS/, 'Chromebook'],
    [/Linux/, 'Linux'],
  ]);
  if (!browser) return system ?? 'Unknown device';
  return system ? `${browser} on ${system}` : browser;
}
