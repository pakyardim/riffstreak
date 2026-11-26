import type { AddressInfo } from 'node:net';

import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { PrismaService } from '@riffstreak/db-main';

import { prismaKnownError } from '../../testing/prisma.mock';
import { PRISMA_UNIQUE_VIOLATION } from '../common/prisma-errors';
import { configureApp } from '../configure-app';
import { PracticeSessionsModule } from './practice-sessions.module';
import { PracticeSessionsService } from './practice-sessions.service';

interface PracticeSessionPrismaMock {
  practiceSession: {
    create: jest.Mock;
    findUnique: jest.Mock;
    findMany: jest.Mock;
    aggregate: jest.Mock;
  };
}

function createMock(): PracticeSessionPrismaMock {
  return {
    practiceSession: {
      create: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      aggregate: jest.fn(),
    },
  };
}

function sessionRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'row-1',
    sessionId: 'session-1',
    durationSeconds: 300,
    endedAt: new Date('2026-11-26T09:00:00.000Z'),
    createdAt: new Date('2026-11-26T09:00:01.000Z'),
    ...overrides,
  };
}

const BODY = { sessionId: 'session-1', durationSeconds: 300, endedAt: '2026-11-26T09:00:00.000Z' };

describe('practice-sessions HTTP API', () => {
  let app: NestExpressApplication;
  const prisma = createMock();
  let baseUrl: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [PracticeSessionsModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({
      bodyParser: false,
      logger: false,
    });
    configureApp(app, { corsOrigins: [], loopbackHostsOnly: false });
    await app.listen(0, '127.0.0.1');
    const { port } = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}/api/practice-sessions`;
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    for (const fn of Object.values(prisma.practiceSession)) {
      fn.mockReset();
    }
  });

  async function post(body: unknown): Promise<Response> {
    return fetch(baseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  describe('POST /practice-sessions', () => {
    it('stores a new session with 201', async () => {
      prisma.practiceSession.create.mockResolvedValue(sessionRow());

      const res = await post(BODY);

      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ sessionId: 'session-1', durationSeconds: 300 });
      expect(prisma.practiceSession.create).toHaveBeenCalledWith({
        data: {
          sessionId: 'session-1',
          durationSeconds: 300,
          endedAt: new Date('2026-11-26T09:00:00.000Z'),
        },
      });
    });

    it('answers a resent sessionId (unique violation) with 200 and the stored row', async () => {
      prisma.practiceSession.create.mockRejectedValue(prismaKnownError(PRISMA_UNIQUE_VIOLATION));
      prisma.practiceSession.findUnique.mockResolvedValue(sessionRow({ id: 'row-first' }));

      const res = await post({ ...BODY, durationSeconds: 301 });

      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        id: 'row-first',
        sessionId: 'session-1',
        durationSeconds: 300,
      });
      expect(prisma.practiceSession.findUnique).toHaveBeenCalledWith({
        where: { sessionId: 'session-1' },
      });
    });

    it('answers every one of several duplicate sends with 200, never 500', async () => {
      prisma.practiceSession.create
        .mockResolvedValueOnce(sessionRow())
        .mockRejectedValue(prismaKnownError(PRISMA_UNIQUE_VIOLATION));
      prisma.practiceSession.findUnique.mockResolvedValue(sessionRow());

      const statuses = [];
      for (let i = 0; i < 3; i++) {
        statuses.push((await post(BODY)).status);
      }

      expect(statuses).toEqual([201, 200, 200]);
    });

    it('still fails on other database errors', async () => {
      prisma.practiceSession.create.mockRejectedValue(new Error('connection lost'));

      const res = await post(BODY);

      expect(res.status).toBe(500);
      expect(prisma.practiceSession.findUnique).not.toHaveBeenCalled();
    });

    it('rejects an invalid body with 400', async () => {
      const res = await post({ sessionId: 'x', durationSeconds: 'long', endedAt: 'never' });

      expect(res.status).toBe(400);
      expect(prisma.practiceSession.create).not.toHaveBeenCalled();
    });
  });

  describe('GET /practice-sessions/today', () => {
    it('sums the sessions that ended today in the client time zone and lists their ids', async () => {
      prisma.practiceSession.findMany.mockResolvedValue([
        { sessionId: 'a', durationSeconds: 120 },
        { sessionId: 'b', durationSeconds: 60 },
      ]);

      const res = await fetch(`${baseUrl}/today?tzOffsetMinutes=-180&includeSessionIds=true`);

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ totalSeconds: 180, sessionIds: ['a', 'b'] });
      const where = prisma.practiceSession.findMany.mock.calls[0][0].where;
      // Istanbul (UTC+3): the local day starts at 21:00 UTC the day before.
      expect((where.endedAt.gte as Date).toISOString()).toMatch(/T21:00:00\.000Z$/);
    });

    it('answers only the total when the ids are not asked for', async () => {
      prisma.practiceSession.aggregate.mockResolvedValue({ _sum: { durationSeconds: 300 } });

      const res = await fetch(`${baseUrl}/today`);

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ totalSeconds: 300 });
      expect(prisma.practiceSession.findMany).not.toHaveBeenCalled();
    });

    it('rejects an out-of-range time zone offset', async () => {
      const res = await fetch(`${baseUrl}/today?tzOffsetMinutes=5000`);

      expect(res.status).toBe(400);
    });
  });
});

describe('PracticeSessionsService', () => {
  it('rethrows the unique violation when the stored row vanished before the lookup', async () => {
    const prisma = createMock();
    const conflict = prismaKnownError(PRISMA_UNIQUE_VIOLATION);
    prisma.practiceSession.create.mockRejectedValue(conflict);
    prisma.practiceSession.findUnique.mockResolvedValue(null);
    const service = new PracticeSessionsService(prisma as unknown as PrismaService);

    await expect(service.create(BODY)).rejects.toBe(conflict);
  });

  it('counts today from the start of the local day', async () => {
    const prisma = createMock();
    prisma.practiceSession.findMany.mockResolvedValue([]);
    const service = new PracticeSessionsService(prisma as unknown as PrismaService);

    const total = await service.getDailyTotal(-180, true, new Date('2026-11-26T12:00:00.000Z'));

    expect(total).toEqual({ totalSeconds: 0, sessionIds: [] });
    expect(prisma.practiceSession.findMany).toHaveBeenCalledWith({
      select: { sessionId: true, durationSeconds: true },
      where: { endedAt: { gte: new Date('2026-11-25T21:00:00.000Z') } },
    });
  });
});
