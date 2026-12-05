/*
 * Minimal structured logger — one JSON object per line.
 * No external dependencies.
 */

import { env } from '../env';

type Level = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_WEIGHT: Record<Level, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40
};

function threshold(): number {
  return LEVEL_WEIGHT[(env.logLevel as Level) ?? 'info'] ?? LEVEL_WEIGHT.info;
}

function emit(level: Level, event: string, context?: Record<string, unknown>) {
  if (LEVEL_WEIGHT[level] < threshold()) return;

  const line = {
    ts: new Date().toISOString(),
    level,
    event,
    ...context
  };

  if (level === 'error') {
    console.error(JSON.stringify(line));
  } else if (level === 'warn') {
    console.warn(JSON.stringify(line));
  } else {
    console.log(JSON.stringify(line));
  }
}

export const logger = {
  debug: (event: string, context?: Record<string, unknown>) =>
    emit('debug', event, context),
  info: (event: string, context?: Record<string, unknown>) =>
    emit('info', event, context),
  warn: (event: string, context?: Record<string, unknown>) =>
    emit('warn', event, context),
  error: (event: string, context?: Record<string, unknown>) =>
    emit('error', event, context)
};
