import { NotFoundException } from '@nestjs/common';

export function songNotFound(id: string): NotFoundException {
  return new NotFoundException(`Song ${id} not found`);
}
