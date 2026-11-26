import { IsDateString, IsInt, IsString } from 'class-validator';

export class CreatePracticeSessionDto {
  @IsString()
  sessionId: string;

  @IsInt()
  durationSeconds: number;

  @IsDateString()
  endedAt: string;
}
