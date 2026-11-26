import { type ArgumentsHost, BadRequestException, Catch } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { Prisma } from '@riffstreak/db-main';

import { PRISMA_INVALID_INPUT_VALUE } from './prisma-errors';

/**
 * SQLSTATEs Postgres raises for request text it cannot handle. The pg driver adapter has no
 * Prisma code for them and throws a bare `DriverAdapterError`:
 * - 22021 character_not_in_repertoire, e.g. 0x00 in a TEXT value or query parameter;
 * - 22P05 untranslatable_character, e.g. `\u0000` in a JSONB value.
 */
const UNSTORABLE_TEXT_SQLSTATES: ReadonlySet<string> = new Set(['22021', '22P05']);

export const UNSTORABLE_INPUT_MESSAGE =
  'The request contains characters the database cannot store (for example NUL bytes)';

/** True for database errors caused by request values Postgres rejects (not server bugs). */
export function isUnstorableInputError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    // 22P02 invalid_text_representation, mapped by the adapter to P2007.
    return error.code === PRISMA_INVALID_INPUT_VALUE;
  }
  if (!(error instanceof Error) || error.name !== 'DriverAdapterError') {
    return false;
  }
  const cause = (error as { cause?: unknown }).cause;
  if (typeof cause !== 'object' || cause === null) {
    return false;
  }
  const code = (cause as { originalCode?: unknown }).originalCode;
  return typeof code === 'string' && UNSTORABLE_TEXT_SQLSTATES.has(code);
}

/**
 * Safety net behind the string cleaning done before every write (`cleanDbText` / `cleanDbJson`):
 * a value Postgres still rejects (for example a NUL byte in a path parameter used in a lookup)
 * becomes a 400 with a readable message instead of a 500. Everything else is handled exactly as
 * by Nest's default exception filter.
 */
@Catch()
export class UnstorableInputFilter extends BaseExceptionFilter {
  override catch(exception: unknown, host: ArgumentsHost): void {
    super.catch(
      isUnstorableInputError(exception)
        ? new BadRequestException(UNSTORABLE_INPUT_MESSAGE)
        : exception,
      host
    );
  }
}
