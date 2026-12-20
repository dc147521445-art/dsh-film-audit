/**
 * tools/film-probe.js — `film_probe` 的 execute：只读容器头 + volumedetect。
 */

import { assertReadableFile } from '../measure/run.js';
import { probeVideo } from '../measure/probe.js';
import { formatProbeText } from '../measure/report.js';

export async function execute(args) {
  const filePath = await assertReadableFile(args?.input);
  const info = await probeVideo(filePath);
  return { text: formatProbeText(info), info };
}
