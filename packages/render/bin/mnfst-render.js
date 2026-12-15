#!/usr/bin/env node
import { main } from '../manifest.render.mjs';

main().catch((err) => {
  if (err?.expected) console.error(err.message);
  else console.error('prerender:', err);
  process.exit(1);
});
