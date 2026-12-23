import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runQuotesFactory } from './quotes_factory.mjs';

export { runQuotesFactory };

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  runQuotesFactory().catch((err) => {
    console.error('[daily_factory] Fatal error:', err);
    process.exit(1);
  });
}
