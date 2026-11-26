import { Prisma, type PrismaService } from '@riffstreak/db-main';

/** The PrismaService surface used by the songs / practice-stats / practice-sessions modules, as jest mocks. */
export interface PrismaMock {
  song: {
    findUnique: jest.Mock;
    findMany: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
    delete: jest.Mock;
    count: jest.Mock;
  };
  songAttempt: {
    findMany: jest.Mock;
    findFirst: jest.Mock;
    groupBy: jest.Mock;
    create: jest.Mock;
    count: jest.Mock;
  };
  practiceSession: {
    create: jest.Mock;
    findMany: jest.Mock;
    aggregate: jest.Mock;
  };
}

export function createPrismaMock(): PrismaMock {
  return {
    song: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      count: jest.fn(),
    },
    songAttempt: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      groupBy: jest.fn(),
      create: jest.fn(),
      count: jest.fn(),
    },
    practiceSession: {
      create: jest.fn(),
      findMany: jest.fn(),
      aggregate: jest.fn(),
    },
  };
}

/**
 * The error Prisma 7 + adapter-pg throws for Postgres errors it has no Prisma code for
 * (`DriverAdapterError` from @prisma/driver-adapter-utils, cause = the adapter's mapped error).
 */
export function driverAdapterError(sqlState: string, message: string): Error {
  const error = new Error(message);
  error.name = 'DriverAdapterError';
  Object.defineProperty(error, 'cause', {
    value: { kind: 'postgres', code: sqlState, originalCode: sqlState, originalMessage: message },
  });
  return error;
}

export function asPrismaService(mock: PrismaMock): PrismaService {
  return mock as unknown as PrismaService;
}

export function prismaKnownError(code: string): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(`Mocked Prisma error ${code}`, {
    code,
    clientVersion: 'test',
  });
}

export const VALID_SUMMARY = {
  title: 'Probe Song',
  artist: 'The Testers',
  format: 'guitar-pro',
  tracks: [
    {
      index: 0,
      name: 'Lead',
      isPercussion: false,
      stringCount: 6,
      tuning: [40, 45, 50, 55, 59, 64],
      capo: 0,
      noteCount: 42,
      isGuitarLike: true,
    },
  ],
  barCount: 12,
  durationMs: 24000,
  initialTempo: 120,
  timeSignature: [4, 4],
  suggestedTrackIndex: 0,
} as const;

/** A Song row as returned with SONG_META_SELECT. */
export function songRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'song-1',
    title: 'Probe Song',
    artist: 'The Testers',
    format: 'guitar-pro',
    fileName: 'probe.gp',
    fileSize: 4,
    summary: VALID_SUMMARY,
    settings: null,
    createdAt: new Date('2026-11-20T10:00:00.000Z'),
    updatedAt: new Date('2026-11-21T10:00:00.000Z'),
    ...overrides,
  };
}

/** A SongAttempt row as returned with ATTEMPT_SUMMARY_SELECT / ATTEMPT_FULL_SELECT. */
export function attemptRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'attempt-1',
    songId: 'song-1',
    mode: 'realtime',
    trackIndex: 0,
    speed: 0.8,
    barStart: null,
    barEnd: null,
    durationMs: 61000,
    accuracyPct: 87.5,
    pitchAccuracyPct: 92,
    timingAccuracyPct: 80,
    totalNotes: 120,
    createdAt: new Date('2026-11-22T10:00:00.000Z'),
    ...overrides,
  };
}
