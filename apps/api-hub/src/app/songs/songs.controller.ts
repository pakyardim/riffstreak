import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';

import { UpdateSongDto } from './dto/update-song.dto';
import { UploadSongDto } from './dto/upload-song.dto';
import { contentDisposition } from './file-name';
import { SongsService } from './songs.service';
import {
  MAX_SONG_FILE_BYTES,
  type SongDto,
  type SongListItemDto,
  type UploadedSongFile,
} from './songs.types';

/** Multipart limits for `POST /songs` (oversized files are rejected with 413). */
export const SONG_UPLOAD_LIMITS = {
  fileSize: MAX_SONG_FILE_BYTES,
  files: 1,
  fields: 10,
  fieldSize: 1024 * 1024,
};

@Controller('songs')
export class SongsController {
  constructor(private readonly songsService: SongsService) {}

  /** multipart/form-data: `file` (song file), `summary` (JSON SongSummary), optional `title`, `artist`. */
  @Post()
  @UseInterceptors(FileInterceptor('file', { limits: SONG_UPLOAD_LIMITS }))
  async create(
    @UploadedFile() file: UploadedSongFile | undefined,
    @Body() dto: UploadSongDto
  ): Promise<SongDto> {
    if (!file) {
      throw new BadRequestException('file is required (multipart field "file")');
    }
    return this.songsService.create(file, dto);
  }

  @Get()
  async list(): Promise<SongListItemDto[]> {
    return this.songsService.list();
  }

  @Get(':id')
  async findOne(@Param('id') id: string): Promise<SongDto> {
    return this.songsService.findOne(id);
  }

  @Get(':id/file')
  async getFile(@Param('id') id: string): Promise<StreamableFile> {
    const file = await this.songsService.getFile(id);
    return new StreamableFile(file.data, {
      type: 'application/octet-stream',
      disposition: contentDisposition(file.fileName),
      length: file.data.byteLength,
    });
  }

  @Patch(':id')
  async update(@Param('id') id: string, @Body() dto: UpdateSongDto): Promise<SongDto> {
    return this.songsService.update(id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Param('id') id: string): Promise<void> {
    await this.songsService.remove(id);
  }
}
