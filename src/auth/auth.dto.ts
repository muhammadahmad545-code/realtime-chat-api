import { ApiProperty } from '@nestjs/swagger';
import { CanBeMissing } from '../common/missing';
import { IsString, Length, Matches, MaxLength } from 'class-validator';

// bcrypt only reads the first 72 bytes.
const NewPassword = () =>
  Length(8, 72, { message: 'Password must be 8 to 72 characters' });

export class NewNameDto {
  @ApiProperty({ example: 'ahmad' })
  @IsString()
  @Matches(/^[A-Za-z0-9_.-]{3,20}$/, {
    message:
      'Username must be 3 to 20 characters: letters, numbers, dots, dashes or underscores',
  })
  username: string;
}

export class RegisterDto extends NewNameDto {
  @ApiProperty({ example: 'a long password', minLength: 8, maxLength: 72 })
  @IsString()
  @NewPassword()
  password: string;
}

export class LoginDto {
  @ApiProperty({ example: 'ahmad' })
  @IsString()
  @MaxLength(100)
  username: string;

  @ApiProperty({ example: 'a long password' })
  @IsString()
  @MaxLength(200)
  password: string;

  @ApiProperty({
    required: false,
    description: 'From the authenticator app, when the account asks for it',
  })
  @CanBeMissing()
  @IsString()
  @MaxLength(20)
  code?: string;
}

export class CodeDto {
  @ApiProperty({ example: '123456', description: 'From your authenticator' })
  @IsString()
  @MaxLength(20)
  code: string;
}

export class RecoverDto {
  @ApiProperty({ example: 'ahmad' })
  @IsString()
  @MaxLength(100)
  username: string;

  @ApiProperty({ example: 'K7QXM-2PBNA-9WFRT-HC4VD' })
  @IsString()
  @MaxLength(60)
  code: string;

  @ApiProperty({ description: 'The new password' })
  @IsString()
  @NewPassword()
  password: string;
}

/** Asked again before anything that could lock the owner out. */
export class ConfirmDto {
  @ApiProperty({ description: 'Your current password' })
  @IsString()
  @MaxLength(200)
  password: string;
}

export class ChangePasswordDto extends ConfirmDto {
  @ApiProperty()
  @IsString()
  @NewPassword()
  newPassword: string;
}
