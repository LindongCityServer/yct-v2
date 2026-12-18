import type { TicketableServiceKind, TravelScheduleTimeScope } from '@yct/contracts';
import { NextResponse } from 'next/server';
import { markResponseNoStore, markResponsePubliclyCacheable } from '../../../../lib/http-cache';
import { readTravelScheduleQuery } from '../../../../lib/travel-schedules';

export const dynamic = 'force-dynamic';

const serviceKinds = new Set<TicketableServiceKind>([
  'coach',
  'ferry',
  'flight',
  'railway',
  'custom',
]);
const timeScopes = new Set<TravelScheduleTimeScope>(['all', 'upcoming', 'past']);

export async function GET(request: Request) {
  const url = new URL(request.url);

  try {
    const result = await readTravelScheduleQuery({
      serviceKind: normalizeServiceKind(url.searchParams.get('serviceKind')),
      query: normalizeString(url.searchParams.get('q')),
      stationName: normalizeString(url.searchParams.get('stationName')),
      originStationName: normalizeString(
        url.searchParams.get('originStationName') ??
          url.searchParams.get('origin') ??
          url.searchParams.get('from'),
      ),
      destinationStationName: normalizeString(
        url.searchParams.get('destinationStationName') ??
          url.searchParams.get('destination') ??
          url.searchParams.get('to'),
      ),
      serviceDate: normalizeServiceDate(
        url.searchParams.get('serviceDate') ?? url.searchParams.get('date'),
      ),
      timeScope: normalizeTimeScope(url.searchParams.get('timeScope')),
    });

    return markResponsePubliclyCacheable(NextResponse.json(result), 30);
  } catch (error) {
    // 失败响应必须显式 no-store：该路径已从代理层 no-store 豁免，不能留下可缓存的 502。
    return markResponseNoStore(
      NextResponse.json(
        {
          error: 'schedule_query_unavailable',
          message: error instanceof Error ? error.message : '班次查询暂不可用。',
        },
        { status: 502 },
      ),
    );
  }
}

function normalizeServiceKind(value: string | null): TicketableServiceKind | 'all' | undefined {
  if (!value || value === 'all') {
    return 'all';
  }

  return serviceKinds.has(value as TicketableServiceKind)
    ? (value as TicketableServiceKind)
    : undefined;
}

function normalizeTimeScope(value: string | null): TravelScheduleTimeScope | undefined {
  if (!value) {
    return undefined;
  }

  return timeScopes.has(value as TravelScheduleTimeScope)
    ? (value as TravelScheduleTimeScope)
    : undefined;
}

function normalizeString(value: string | null): string | undefined {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

function normalizeServiceDate(value: string | null): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed || !/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return undefined;
  }

  const [yearText, monthText, dayText] = trimmed.split('-');
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
    ? trimmed
    : undefined;
}
