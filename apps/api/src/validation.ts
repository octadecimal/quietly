import { BadRequestException, HttpException, HttpStatus } from '@nestjs/common';

export function fields(input: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new BadRequestException('Expected a JSON object');
  }
  const values = input as Record<string, unknown>;
  for (const key of Object.keys(values)) {
    if (!allowed.includes(key)) throw new BadRequestException('Unexpected field');
  }
  return values;
}

export function text(value: unknown, name: string, max: number, min = 1): string {
  if (typeof value === 'string' && value.length <= max) {
    const trimmed = value.trim();
    if (trimmed.length >= min) return trimmed;
  }
  throw new BadRequestException(`${name} must have ${min}–${max} characters`);
}

export function integer(value: unknown, name: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max) {
    return value;
  }
  throw new BadRequestException(`Invalid ${name}`);
}

export function ageOn(date: string, today = new Date().toISOString().slice(0, 10)): number {
  const years = Number(today.slice(0, 4)) - Number(date.slice(0, 4));
  return today.slice(5) < date.slice(5) ? years - 1 : years;
}

export class RateLimit {
  // shortcut: process-local limits, use shared limits before running multiple instances.
  private readonly counts = new Map<string, { count: number; expiresAt: number }>();

  constructor(private readonly allowance: number, private readonly duration: number) {}

  take(key: string): void {
    const now = Date.now();
    const current = this.counts.get(key);
    if (current && current.expiresAt > now) {
      if (current.count >= this.allowance) this.reject();
      current.count++;
      return;
    }
    if (!current && this.counts.size >= 4096) {
      for (const [entry, limit] of this.counts) {
        if (limit.expiresAt <= now) this.counts.delete(entry);
      }
      if (this.counts.size >= 4096) this.reject();
    }
    this.counts.set(key, { count: 1, expiresAt: now + this.duration });
  }

  private reject(): never {
    throw new HttpException('Too many requests', HttpStatus.TOO_MANY_REQUESTS);
  }
}
