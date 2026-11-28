import { LoggerService } from '@nestjs/common';
import {
  context as otelContext,
  isSpanContextValid,
  trace as otelTrace,
} from '@opentelemetry/api';
import { getLogContext } from './log-context';

type JsonLogLevel = 'debug' | 'error' | 'fatal' | 'info' | 'verbose' | 'warn';

interface JsonLogEntry {
  timestamp: string;
  level: JsonLogLevel;
  service: string;
  correlation_id: string | null;
  job_id: string | null;
  trace_id: string | null;
  span_id: string | null;
  message: unknown;
  context?: string;
  trace?: string;
}

export class JsonLogger implements LoggerService {
  private readonly service: string;

  constructor(service?: string) {
    this.service =
      service?.trim() || process.env.SERVICE_NAME?.trim() || 'search-service';
  }

  log(message: unknown, ...optionalParams: unknown[]): void {
    this.write('info', message, optionalParams);
  }

  error(message: unknown, ...optionalParams: unknown[]): void {
    this.write('error', message, optionalParams);
  }

  warn(message: unknown, ...optionalParams: unknown[]): void {
    this.write('warn', message, optionalParams);
  }

  debug(message: unknown, ...optionalParams: unknown[]): void {
    this.write('debug', message, optionalParams);
  }

  verbose(message: unknown, ...optionalParams: unknown[]): void {
    this.write('verbose', message, optionalParams);
  }

  fatal(message: unknown, ...optionalParams: unknown[]): void {
    this.write('fatal', message, optionalParams);
  }

  private write(
    level: JsonLogLevel,
    message: unknown,
    optionalParams: unknown[],
  ): void {
    const strings = optionalParams.filter(
      (param): param is string => typeof param === 'string',
    );

    const isError = level === 'error' || level === 'fatal';
    const context = strings[strings.length - 1];
    const trace = isError && strings.length > 1 ? strings[0] : undefined;
    const logContext = getLogContext();
    const activeSpanContext = otelTrace.getSpan(otelContext.active())?.spanContext();
    const spanContext =
      activeSpanContext && isSpanContextValid(activeSpanContext)
        ? activeSpanContext
        : undefined;

    const entry: JsonLogEntry = {
      timestamp: new Date().toISOString(),
      level,
      service: this.service,
      correlation_id: logContext?.correlationId ?? null,
      job_id: logContext?.jobId ?? null,
      trace_id: spanContext?.traceId ?? null,
      span_id: spanContext?.spanId ?? null,
      message: this.serialize(message),
      ...(context ? { context } : {}),
      ...(trace ? { trace } : {}),
    };

    const line = `${JSON.stringify(entry)}\n`;

    if (isError) {
      process.stderr.write(line);
      return;
    }

    process.stdout.write(line);
  }

  private serialize(value: unknown): unknown {
    if (value instanceof Error) {
      return {
        name: value.name,
        message: value.message,
        stack: value.stack,
      };
    }

    if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      return value;
    }

    try {
      return JSON.parse(JSON.stringify(value)) as unknown;
    } catch {
      return String(value);
    }
  }
}
