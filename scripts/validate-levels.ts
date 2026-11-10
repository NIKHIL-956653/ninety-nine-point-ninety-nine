import { ticksToSeconds } from '../src/engine/core/Tick';
import { Simulation, type Verdict } from '../src/engine/index';
import type { LevelSpec } from '../src/levels/schema/LevelSpec';

/**
 * Level files carry their own proof (blueprint section 5). Each level runs twice, headless:
 * the untouched board must FAIL on the SLA lines its lesson depends on, and the reference
 * solution must PASS. Run it with `npm run validate`.
 */

export interface LevelReport {
  id: string;
  title: string;
  broken: Verdict;
  solved: Verdict;
  /** Empty when the level is sound. */
  problems: string[];
}

export function validateLevel(level: LevelSpec, attempt = 1): LevelReport {
  const broken = new Simulation(level, { attempt }).run();
  const { board, actions } = level.solution;
  const solved = new Simulation(level, { attempt, actions, ...(board && { board }) }).run();

  const problems: string[] = [];
  if (broken.pass) problems.push('the broken board passes: there is nothing to fix');
  for (const line of level.brokenFailsOn) {
    if (!broken.failed.includes(line)) problems.push(`the broken board does not fail on ${line}`);
  }
  if (!solved.pass) problems.push(`the reference solution fails on ${solved.failed.join(', ')}`);
  return { id: level.id, title: level.title, broken, solved, problems };
}

export const validateCampaign = (levels: readonly LevelSpec[], attempt = 1): LevelReport[] =>
  levels.map((level) => validateLevel(level, attempt));

const describe = (verdict: Verdict): string => {
  const outcome = verdict.pass ? `PASS ${'*'.repeat(verdict.stars)}` : `FAIL (${verdict.failed.join(', ')})`;
  const meltdown = verdict.meltdownTick === undefined ? '' : `  meltdown at ${ticksToSeconds(verdict.meltdownTick).toFixed(0)} s`;
  const figures = `p ${verdict.latencyMs.toFixed(0)} ms  avail ${(verdict.availability * 100).toFixed(2)}%  bill $${verdict.bill.toFixed(0)}`;
  return `${outcome.padEnd(34)} ${figures}${meltdown}`;
};

export function formatReport(reports: readonly LevelReport[]): string {
  const lines = reports.flatMap((report) => [
    `${report.problems.length === 0 ? 'ok  ' : 'BAD '} ${report.id} ${report.title}`,
    `      broken    ${describe(report.broken)}`,
    `      solution  ${describe(report.solved)}`,
    ...report.problems.map((problem) => `      ! ${problem}`),
  ]);
  const bad = reports.filter((report) => report.problems.length > 0).length;
  return [...lines, `${reports.length - bad} of ${reports.length} levels sound`].join('\n');
}
