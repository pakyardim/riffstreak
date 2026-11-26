import { Prisma } from '@riffstreak/db-main';

/** Prisma error codes api-hub reacts to. https://www.prisma.io/docs/orm/reference/error-reference */
export const PRISMA_UNIQUE_VIOLATION = 'P2002';
export const PRISMA_FOREIGN_KEY_VIOLATION = 'P2003';
export const PRISMA_INVALID_INPUT_VALUE = 'P2007';
export const PRISMA_RECORD_NOT_FOUND = 'P2025';

export function isPrismaError(error: unknown, code: string): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;
}
