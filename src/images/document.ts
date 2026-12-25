import { BadRequestException } from '@nestjs/common';
import { tidy } from '../common/text';

const MAX_NAME = 100;

const starts = (data: Buffer, ...signs: string[]) =>
  signs.some((sign) => data.toString('latin1', 0, sign.length) === sign);
const isZip = (data: Buffer) => starts(data, 'PK\x03\x04', 'PK\x05\x06');
const isRtf = (data: Buffer) => starts(data, '{\\rtf');
/** Word, Excel and PowerPoint files from before 2007. */
const isOldOffice = (data: Buffer) =>
  starts(data, '\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1');
/** A program or a picture always has a zero byte somewhere near its start. */
const isText = (data: Buffer) =>
  starts(data, '\xff\xfe', '\xfe\xff') || !data.subarray(0, 8192).includes(0);

/** Only documents: nothing that runs when someone opens it. */
const KINDS: Record<string, (data: Buffer) => boolean> = {
  pdf: (data) => data.subarray(0, 1024).includes('%PDF-'),
  doc: (data) => isOldOffice(data) || isRtf(data),
  xls: isOldOffice,
  ppt: isOldOffice,
  docx: isZip,
  xlsx: isZip,
  pptx: isZip,
  odt: isZip,
  ods: isZip,
  odp: isZip,
  epub: isZip,
  pages: isZip,
  numbers: isZip,
  key: isZip,
  zip: isZip,
  rtf: isRtf,
  txt: isText,
  csv: isText,
  md: isText,
  json: isText,
  ics: isText,
};

/** A name that is safe to save on any computer, with the ending of its kind. */
export function documentName(sent: string, data: Buffer): string {
  const name = tidy(
    sent
      // What turns text around could make "exe.pdf" look like something else.
      .replace(/[\p{Cc}\p{Cf}]+/gu, '')
      .replace(/[\\/:*?"<>|]+/g, '-')
      .replace(/\s+/g, ' '),
  );
  const dot = name.lastIndexOf('.');
  const ending = name.slice(dot + 1).toLowerCase();
  const check = Object.hasOwn(KINDS, ending) ? KINDS[ending] : undefined;
  if (dot < 0 || !check) {
    throw new BadRequestException(
      'This kind of file cannot be sent. Documents can, such as PDF, Word, Excel, PowerPoint, text and ZIP files',
    );
  }
  if (!data.length) throw new BadRequestException('This file is empty');
  if (!check(data)) {
    throw new BadRequestException(
      `This is not really a ${ending.toUpperCase()} file, or it is damaged`,
    );
  }
  const start = name.slice(0, dot).replace(/^[.\s]+/, '');
  const letters = [...(start || 'document')].slice(0, MAX_NAME).join('');
  return `${letters}.${ending}`;
}
