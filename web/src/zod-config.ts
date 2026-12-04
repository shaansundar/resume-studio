import { z } from 'zod';

/**
 * Zod compiles faster parsers with `new Function` when the page allows it, and probes for that by trying.
 * The hosted app's Content-Security-Policy forbids eval, so the probe is reported as a violation. Skip it:
 * the plain parser is fast enough for a resume.
 */
z.config({ jitless: true });
