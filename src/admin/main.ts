import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AdminModule } from './admin.module';
import {
  DEFAULT_DLQ_PEEK_LIMIT,
  DEFAULT_DLQ_REDRIVE_LIMIT,
  DlqAdmin,
} from './dlq-admin';

const USAGE = `Usage: npm run admin -- <command> [options]

Commands:
  list-dlq [--limit N]     Inspect search.indexing.dlq messages without removing them (default limit ${DEFAULT_DLQ_PEEK_LIMIT}). Requires RABBITMQ_URL.
  redrive-dlq [--limit N]  Move DLQ messages back through the retry queue for reprocessing (default limit ${DEFAULT_DLQ_REDRIVE_LIMIT}). Requires RABBITMQ_URL.`;

function readOption(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);

  if (index === -1) {
    return undefined;
  }

  return args[index + 1];
}

function readPositiveIntOption(
  args: string[],
  name: string,
  fallback: number,
): number {
  const raw = readOption(args, name);

  if (raw === undefined) {
    return fallback;
  }

  if (!/^\d+$/.test(raw)) {
    throw new Error(`${name} must be a positive integer`);
  }

  const parsed = Number(raw);

  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer`);
  }

  return parsed;
}

function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

async function run(command: string, args: string[]): Promise<void> {
  const app = await NestFactory.createApplicationContext(AdminModule, {
    logger: false,
  });

  try {
    switch (command) {
      case 'list-dlq': {
        const limit = readPositiveIntOption(
          args,
          '--limit',
          DEFAULT_DLQ_PEEK_LIMIT,
        );
        printJson(await app.get(DlqAdmin).list(limit));
        break;
      }

      case 'redrive-dlq': {
        const limit = readPositiveIntOption(
          args,
          '--limit',
          DEFAULT_DLQ_REDRIVE_LIMIT,
        );
        printJson(await app.get(DlqAdmin).redrive(limit));
        break;
      }

      default:
        console.error(USAGE);
        process.exitCode = 1;
    }
  } finally {
    await app.close();
  }
}

const [, , command, ...args] = process.argv;

if (!command) {
  console.error(USAGE);
  process.exitCode = 1;
} else {
  run(command, args).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
