import { randomUUID } from 'crypto';
import { JwtService } from '@nestjs/jwt';
import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Image } from '../src/images/image.schema';
import { MAX_BYTES_PER_DAY } from '../src/images/images.service';
import { bearer, JWT_SECRET, next, PNG, useChat } from './helpers';

describe('connection and pictures', () => {
  const { chat, send, makeRoom, as, get } = useChat();
  beforeEach(() => makeRoom('general', [chat.bob]));

  const upload = async (as = chat.ann) =>
    (
      await chat.t
        .http()
        .post('/chat/images')
        .set('Authorization', bearer(as))
        .attach('image', PNG, 'a.png')
        .expect(201)
    ).body.id as string;
  describe('connection', () => {
    it('refuses people who are not signed in', async () => {
      await expect(chat.t.connect()).rejects.toThrow('unauthorized');
      await expect(chat.t.connect('nonsense')).rejects.toThrow('unauthorized');
    });

    it('ends when the sign-in ends', async () => {
      const { sub, sid } = new JwtService().decode<Record<string, string>>(
        chat.ann.token,
      );
      const token = new JwtService({ secret: JWT_SECRET }).sign(
        { sub, sid },
        { expiresIn: 2 },
      );
      const socket = await chat.t.connect(token);
      expect(await next(socket, 'disconnect')).toBe('io server disconnect');
    });
  });

  describe('pictures in messages', () => {
    it('are sent, shown and kept', async () => {
      const imageId = await upload();
      const res = await send({
        room: 'general',
        imageId,
        imageWidth: 1,
        imageHeight: 1,
      });
      expect(res.body.image).toEqual({ id: imageId, width: 1, height: 1 });
      await chat.t.http().get(`/images/${imageId}`).expect(200);
    });

    it('cannot be taken from someone else, reused or made up', async () => {
      const imageId = await upload(chat.bob);
      await send({ room: 'general', imageId }).expect(400);
      await send({ room: 'general', imageId }, chat.bob).expect(201);
      await send({ room: 'general', imageId }, chat.bob).expect(400);
      await send({ room: 'general', imageId: randomUUID() }).expect(400);
    });

    it('are gone for good when the message is deleted', async () => {
      const imageId = await upload();
      const { body } = await send({ room: 'general', imageId });
      await as(chat.ann, 'delete', `/chat/messages/${body._id}`).expect(200);
      await get(`/images/${imageId}`).expect(404);
    });

    it('are limited per person, not per network', async () => {
      await Promise.all(Array.from({ length: 20 }, () => upload()));
      await chat.t
        .http()
        .post('/chat/images')
        .set('Authorization', bearer(chat.ann))
        .attach('image', PNG, 'a.png')
        .expect(429);
      await upload(chat.bob);
    });

    it('have a daily limit per person', async () => {
      const images = chat.t.app.get<Model<Image>>(getModelToken(Image.name));
      await images.updateMany({}, { $set: { size: 0 } });
      await upload();
      await images.updateMany({}, { $set: { size: MAX_BYTES_PER_DAY } });
      await chat.t
        .http()
        .post('/chat/images')
        .set('Authorization', bearer(chat.ann))
        .attach('image', PNG, 'a.png')
        .expect(429);
      await upload(chat.bob);
    });

    it('must be real pictures', async () => {
      await chat.t
        .http()
        .post('/chat/images')
        .set('Authorization', bearer(chat.ann))
        .attach('image', Buffer.from('<svg></svg>........'), 'a.svg')
        .expect(400);
    });
  });
});
