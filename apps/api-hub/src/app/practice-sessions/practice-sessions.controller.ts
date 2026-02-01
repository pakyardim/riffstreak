import { Body, Controller, Get, Post } from '@nestjs/common';

import { CreatePracticeSessionDto } from './dto/create-practice-session.dto';
import { PracticeSessionsService } from './practice-sessions.service';

@Controller('practice-sessions')
export class PracticeSessionsController {
  constructor(private readonly practiceSessionsService: PracticeSessionsService) {}

  @Post()
  async create(@Body() createPracticeSessionDto: CreatePracticeSessionDto) {
    return this.practiceSessionsService.create(createPracticeSessionDto);
  }

  @Get('today')
  async getDailyTotal() {
    return this.practiceSessionsService.getDailyTotal();
  }
}
