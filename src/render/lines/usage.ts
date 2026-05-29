import type { RenderContext } from '../../types.js';
import { isLimitReached } from '../../types.js';
import { getProviderLabel } from '../../stdin.js';
import { critical, label, getQuotaColor, quotaBar, RESET } from '../colors.js';
import { getAdaptiveBarWidth } from '../../utils/terminal.js';

const FIVE_HOUR_MS = 5 * 60 * 60 * 1000;
const SEVEN_DAY_MS = 7 * 24 * 60 * 60 * 1000;

// Suppress the ratio for the first slice of a window: elapsed time is the
// denominator, so near zero it makes the ratio explode meaninglessly.
const MIN_ELAPSED_FRACTION = 0.02;   // ~6 min into a 5h window
// Cap so the rendered ratio stays one digit (pairs with toFixed(1) -> "9.9×").
const MAX_PACE = 9.9;

// Stoplight scale: the first band whose threshold the ratio is under wins; a
// ratio at/above the last threshold falls through to PACE_DANGER.
// 256-color, dark shades tuned for a light background.
const PACE_BANDS: Array<[number, string]> = [
  [0.5,  '\x1b[38;5;28m'],    // way under  -> dark green
  [0.85, '\x1b[38;5;64m'],    // under       -> olive green
  [1.15, '\x1b[38;5;136m'],   // on pace     -> amber
  [1.5,  '\x1b[38;5;166m'],   // over        -> dark orange
  [2.5,  '\x1b[38;5;160m'],   // well over   -> red
];
const PACE_DANGER = '\x1b[38;5;90m';            // ratio >= 2.5 -> purple

function computePace(percent: number | null, resetAt: Date | null, windowMs: number): number | null {
  if (percent === null || !resetAt) return null;
  const remaining = resetAt.getTime() - Date.now();
  const elapsedFraction = (windowMs - remaining) / windowMs;
  if (elapsedFraction <= MIN_ELAPSED_FRACTION) return null;
  return Math.min((percent / 100) / elapsedFraction, MAX_PACE);
}

function paceColor(ratio: number): string {
  for (const [threshold, ansi] of PACE_BANDS) {
    if (ratio < threshold) return ansi;
  }
  return PACE_DANGER;
}

function formatPace(ratio: number | null): string {
  if (ratio === null) return '';
  return `${paceColor(ratio)}${ratio.toFixed(1)}×${RESET}`;
}

export function renderUsageLine(ctx: RenderContext): string | null {
  const display = ctx.config?.display;
  const colors = ctx.config?.colors;

  if (display?.showUsage === false) {
    return null;
  }

  if (!ctx.usageData) {
    return null;
  }

  if (getProviderLabel(ctx.stdin)) {
    return null;
  }

  const usageLabel = label('Usage', colors);

  if (isLimitReached(ctx.usageData)) {
    const resetTime = ctx.usageData.fiveHour === 100
      ? formatResetTime(ctx.usageData.fiveHourResetAt)
      : formatResetTime(ctx.usageData.sevenDayResetAt);
    return `${usageLabel} ${critical(`⚠ Limit reached${resetTime ? ` (resets ${resetTime})` : ''}`, colors)}`;
  }

  const threshold = display?.usageThreshold ?? 0;
  const fiveHour = ctx.usageData.fiveHour;
  const sevenDay = ctx.usageData.sevenDay;

  const effectiveUsage = Math.max(fiveHour ?? 0, sevenDay ?? 0);
  if (effectiveUsage < threshold) {
    return null;
  }

  const usageBarEnabled = display?.usageBarEnabled ?? true;
  const barWidth = getAdaptiveBarWidth();

  if (fiveHour === null && sevenDay !== null) {
    const weeklyOnlyPart = formatUsageWindowPart({
      label: '7d',
      percent: sevenDay,
      resetAt: ctx.usageData.sevenDayResetAt,
      colors,
      usageBarEnabled,
      barWidth,
      windowMs: SEVEN_DAY_MS,
      forceLabel: true,
    });
    return `${usageLabel} ${weeklyOnlyPart}`;
  }

  const fiveHourPart = formatUsageWindowPart({
    label: '5h',
    percent: fiveHour,
    resetAt: ctx.usageData.fiveHourResetAt,
    colors,
    usageBarEnabled,
    barWidth,
    windowMs: FIVE_HOUR_MS,
  });

  if (sevenDay !== null) {
    const sevenDayPart = formatUsageWindowPart({
      label: '7d',
      percent: sevenDay,
      resetAt: ctx.usageData.sevenDayResetAt,
      colors,
      usageBarEnabled,
      barWidth,
      windowMs: SEVEN_DAY_MS,
    });
    return `${usageLabel} ${fiveHourPart} | ${sevenDayPart}`;
  }

  return `${usageLabel} ${fiveHourPart}`;
}

function formatUsagePercent(percent: number | null, colors?: RenderContext['config']['colors']): string {
  if (percent === null) {
    return label('--', colors);
  }
  const color = getQuotaColor(percent, colors);
  return `${color}${percent}%${RESET}`;
}

function formatUsageWindowPart({
  label,
  percent,
  resetAt,
  colors,
  usageBarEnabled,
  barWidth,
  windowMs,
  forceLabel = false,
}: {
  label: '5h' | '7d';
  percent: number | null;
  resetAt: Date | null;
  colors?: RenderContext['config']['colors'];
  usageBarEnabled: boolean;
  barWidth: number;
  windowMs: number;
  forceLabel?: boolean;
}): string {
  const usageDisplay = formatUsagePercent(percent, colors);
  const reset = formatResetTime(resetAt);
  const pace = formatPace(computePace(percent, resetAt, windowMs));
  const paceSuffix = pace ? ` ${pace}` : '';

  if (usageBarEnabled) {
    const body = reset
      ? `${quotaBar(percent ?? 0, barWidth, colors)} ${usageDisplay}${paceSuffix} (resets in ${reset})`
      : `${quotaBar(percent ?? 0, barWidth, colors)} ${usageDisplay}${paceSuffix}`;
    return forceLabel ? `${label}: ${body}` : body;
  }

  return reset
    ? `${label}: ${usageDisplay}${paceSuffix} (resets in ${reset})`
    : `${label}: ${usageDisplay}${paceSuffix}`;
}

function formatResetTime(resetAt: Date | null): string {
  if (!resetAt) return '';
  const now = new Date();
  const diffMs = resetAt.getTime() - now.getTime();
  if (diffMs <= 0) return '';

  const diffMins = Math.ceil(diffMs / 60000);
  if (diffMins < 60) return `${diffMins}m`;

  const hours = Math.floor(diffMins / 60);
  const mins = diffMins % 60;

  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    if (remHours > 0) return `${days}d ${remHours}h`;
    return `${days}d`;
  }

  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}
