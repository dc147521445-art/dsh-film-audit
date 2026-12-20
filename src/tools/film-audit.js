/**
 * tools/film-audit.js — `film_audit` 的 execute：交给 measure/audit.js 编排。
 */

import { runAudit } from '../measure/audit.js';

export async function execute(args) {
  return runAudit(args);
}
