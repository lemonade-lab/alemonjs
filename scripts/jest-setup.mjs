import process from 'node:process';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Keep each suite away from the developer's bot configuration and log files.
process.env.CFG_PATH = join(tmpdir(), randomUUID(), 'alemon.config.yaml');
process.env.LOG_FILE = 'false';
