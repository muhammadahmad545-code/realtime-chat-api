import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length, Matches, MaxLength } from 'class-validator';

export class RegisterDto {
  @ApiProperty({ example: 'ahmad' })
  @IsString()
  @Matches(/^[A-Za-z0-9_.-]{3,20}$/, {
    message:
      'Username must be 3 to 20 characters: letters, numbers, dots, dashes or underscores',
  })
  username: string;

  // bcrypt only reads the first 72 characters.
  @ApiProperty({ example: 'a long password', minLength: 8, maxLength: 72 })
  @IsString()
  @Length(8, 72, { message: 'Password must be 8 to 72 characters' })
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
}
