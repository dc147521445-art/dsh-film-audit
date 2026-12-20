/**
 * tools/register.js — 三个工具的注册入口（spec + handler 拼在一起）。
 */

import { probeToolSpec, auditToolSpec, framesToolSpec } from '../tool-spec.js';
import * as filmProbe from './film-probe.js';
import * as filmAudit from './film-audit.js';
import * as filmFrames from './film-frames.js';

/**
 * @param {(spec: object) => object} defineTool - 宿主 defineTool 或兜底版
 * @returns {object[]} 已 defineTool() 好的工具定义
 */
export function filmAuditTools(defineTool) {
  return [
    defineTool({ ...probeToolSpec(), execute: (args, exec) => filmProbe.execute(args, exec) }),
    defineTool({ ...auditToolSpec(), execute: (args, exec) => filmAudit.execute(args, exec) }),
    defineTool({ ...framesToolSpec(), execute: (args, exec) => filmFrames.execute(args, exec) }),
  ];
}
