import { NextResponse } from 'next/server';
import {
  readTransitNetworkHealthReport,
  TransitNetworkHealthPlanningUnavailableError,
} from '../../../../lib/transit-network-health';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    return NextResponse.json(await readTransitNetworkHealthReport());
  } catch (error) {
    if (error instanceof TransitNetworkHealthPlanningUnavailableError) {
      return NextResponse.json(
        {
          error: error.code,
          message: error.message,
          retryable: error.retryable,
        },
        {
          status: 503,
          headers: {
            'Retry-After': '60',
          },
        },
      );
    }
    throw error;
  }
}
