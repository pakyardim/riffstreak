import { createHash } from 'node:crypto';

import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma, PrismaService } from '@riffstreak/db-main';

import { cleanDbJson, cleanDbText } from '../common/db-text';
import {
  isPrismaError,
  PRISMA_RECORD_NOT_FOUND,
  PRISMA_UNIQUE_VIOLATION,
} from '../common/prisma-errors';
import type { UpdateSongDto } from './dto/update-song.dto';
import type { UploadSongDto } from './dto/upload-song.dto';
import { decodeMultipartFileName, fileNameStem, sanitizeFileName } from './file-name';
import {
  EMPTY_ATTEMPT_STATS,
  SCORED_ATTEMPT_WHERE,
  SONG_META_SELECT,
  type SongAttemptStats,
  toSongDto,
  toSongListItemDto,
} from './song.mapper';
import { songNotFound } from './song-not-found';
import { parseSongSummary } from './song-summary';
import { cleanSongText } from './song-text';
import type { SongDto, SongFile, SongListItemDto, UploadedSongFile } from './songs.types';

/** Fallback title when neither the request, the summary nor the file name provides one. */
const UNTITLED_SONG = 'Untitled song';

/** First argument that is non-blank once cleaned (see `cleanSongText`), cleaned. */
function firstNonBlank(...values: Array<string | null | undefined>): string | null {
  for (const value of values) {
    const text = typeof value === 'string' ? cleanSongText(value) : '';
    if (text) {
      return text;
    }
  }
  return null;
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

@Injectable()
export class SongsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Stores an uploaded song. Files are deduplicated by sha256: uploading bytes that are already
   * stored returns the existing song unchanged.
   */
  async create(file: UploadedSongFile, dto: UploadSongDto): Promise<SongDto> {
    if (file.buffer.length === 0) {
      throw new BadRequestException('The uploaded file is empty');
    }
    const summary = parseSongSummary(dto.summary);
    const fileHash = sha256Hex(file.buffer);

    const existing = await this.findByHash(fileHash);
    if (existing) {
      return existing;
    }

    const fileName = sanitizeFileName(decodeMultipartFileName(file.originalname));
    const title = firstNonBlank(dto.title, summary.title, fileNameStem(fileName)) ?? UNTITLED_SONG;
    const artist = firstNonBlank(dto.artist, summary.artist);

    try {
      const created = await this.prisma.song.create({
        data: {
          title,
          artist,
          format: summary.format,
          fileName,
          fileHash,
          fileSize: file.buffer.length,
          fileData: new Uint8Array(file.buffer),
          summary: summary as unknown as Prisma.InputJsonObject,
        },
        select: SONG_META_SELECT,
      });
      return toSongDto(created);
    } catch (error) {
      // The same file was uploaded concurrently and the other request won the race.
      if (isPrismaError(error, PRISMA_UNIQUE_VIOLATION)) {
        const winner = await this.findByHash(fileHash);
        if (winner) {
          return winner;
        }
      }
      throw error;
    }
  }

  /**
   * All songs, newest first, with attempt aggregates. Never loads file bytes.
   * Every attempt counts for `attemptCount` / `lastPracticedAt`; the accuracy figures only use
   * scored attempts (see `MIN_SCORED_ATTEMPT_NOTES`), so a run stopped after one note cannot
   * become the best score.
   */
  async list(): Promise<SongListItemDto[]> {
    const [songs, groups, scoredGroups] = await Promise.all([
      this.prisma.song.findMany({ select: SONG_META_SELECT, orderBy: { createdAt: 'desc' } }),
      this.prisma.songAttempt.groupBy({
        by: ['songId'],
        _count: { _all: true },
        _max: { createdAt: true },
      }),
      this.prisma.songAttempt.groupBy({
        by: ['songId'],
        where: SCORED_ATTEMPT_WHERE,
        _max: { accuracyPct: true, createdAt: true },
      }),
    ]);

    const stats = new Map<string, SongAttemptStats>();
    for (const group of groups) {
      stats.set(group.songId, {
        attemptCount: group._count._all,
        bestAccuracyPct: null,
        lastAccuracyPct: null,
        lastPracticedAt: group._max.createdAt,
      });
    }
    const latestKeys: Array<{ songId: string; createdAt: Date }> = [];
    for (const group of scoredGroups) {
      const entry = stats.get(group.songId);
      if (!entry) {
        continue;
      }
      entry.bestAccuracyPct = group._max.accuracyPct;
      if (group._max.createdAt) {
        latestKeys.push({ songId: group.songId, createdAt: group._max.createdAt });
      }
    }

    // One query for the most recent scored attempt of every song (served by the (songId, createdAt) index).
    if (latestKeys.length > 0) {
      const latest = await this.prisma.songAttempt.findMany({
        where: { ...SCORED_ATTEMPT_WHERE, OR: latestKeys },
        select: { songId: true, accuracyPct: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      const seen = new Set<string>();
      for (const attempt of latest) {
        const entry = stats.get(attempt.songId);
        if (entry && !seen.has(attempt.songId)) {
          seen.add(attempt.songId);
          entry.lastAccuracyPct = attempt.accuracyPct;
        }
      }
    }

    return songs.map((song) => toSongListItemDto(song, stats.get(song.id) ?? EMPTY_ATTEMPT_STATS));
  }

  async findOne(id: string): Promise<SongDto> {
    const song = await this.prisma.song.findUnique({ where: { id }, select: SONG_META_SELECT });
    if (!song) {
      throw songNotFound(id);
    }
    return toSongDto(song);
  }

  async getFile(id: string): Promise<SongFile> {
    const song = await this.prisma.song.findUnique({
      where: { id },
      select: { fileName: true, fileData: true },
    });
    if (!song) {
      throw songNotFound(id);
    }
    return { fileName: song.fileName, data: song.fileData };
  }

  async update(id: string, dto: UpdateSongDto): Promise<SongDto> {
    const data: Prisma.SongUpdateInput = {};
    if (dto.title !== undefined) {
      const title = cleanDbText(dto.title).trim();
      if (!title) {
        throw new BadRequestException('title should not be empty');
      }
      data.title = title;
    }
    if (dto.artist !== undefined) {
      data.artist = (dto.artist == null ? '' : cleanDbText(dto.artist).trim()) || null;
    }
    if (dto.settings !== undefined) {
      data.settings =
        dto.settings === null
          ? Prisma.DbNull
          : (cleanDbJson(dto.settings) as unknown as Prisma.InputJsonObject);
    }
    if (Object.keys(data).length === 0) {
      return this.findOne(id);
    }
    try {
      const song = await this.prisma.song.update({
        where: { id },
        data,
        select: SONG_META_SELECT,
      });
      return toSongDto(song);
    } catch (error) {
      if (isPrismaError(error, PRISMA_RECORD_NOT_FOUND)) {
        throw songNotFound(id);
      }
      throw error;
    }
  }

  /** Deletes a song and (by cascade) its attempts. */
  async remove(id: string): Promise<void> {
    try {
      await this.prisma.song.delete({ where: { id }, select: { id: true } });
    } catch (error) {
      if (isPrismaError(error, PRISMA_RECORD_NOT_FOUND)) {
        throw songNotFound(id);
      }
      throw error;
    }
  }

  private async findByHash(fileHash: string): Promise<SongDto | null> {
    const song = await this.prisma.song.findUnique({
      where: { fileHash },
      select: SONG_META_SELECT,
    });
    return song ? toSongDto(song) : null;
  }
}
