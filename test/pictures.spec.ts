import { randomUUID } from 'crypto';
import { JwtService } from '@nestjs/jwt';
import { bearer, JWT_SECRET, next, PNG, useChat } from './helpers';

describe('connection and pictures', () => {
  const { chat, send } = useChat();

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
      const { sub } = new JwtService().decode<{ sub: string }>(chat.ann.token);
      const token = new JwtService({ secret: JWT_SECRET }).sign(
        { sub },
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
