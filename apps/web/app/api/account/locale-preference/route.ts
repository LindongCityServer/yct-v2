import { NextRequest, NextResponse } from 'next/server';
import { localePreferenceSchema } from '@yct/schemas';
import {
  createDefaultLocalePreference,
  resolveLocalePreference,
} from '../../../../lib/locale-preference-store';
import {
  readUserLocalePreference,
  updateUserLocalePreference,
} from '../../../../lib/locale-preference-workflow';
import { markResponseNoStore } from '../../../../lib/http-cache';
import { requireActiveLdpassUser } from '../../../../lib/user-auth';
import { formatValidationErrorMessage } from '../../../../lib/validation-error-message';

export async function GET(request: NextRequest) {
  const user = await requireActiveLdpassUser(request);
  if (!user.ok) {
    // 匿名访客也返回默认偏好：语言偏好不涉及隐私数据，返回 401 只会在每个页面刷出噪音。
    if (user.response.status === 401) {
      const acceptLanguage = request.headers.get('accept-language');
      return markResponseNoStore(
        NextResponse.json({
          // anonymous 标记让客户端跳过本地偏好覆盖：匿名默认值只用于消除 401 噪音。
          item: {
            ...createDefaultLocalePreference({
              userId: 'anonymous',
              ldpassUserId: 'anonymous',
              resolvedLocale: resolveLocalePreference('system', acceptLanguage),
            }),
            anonymous: true,
          },
        }),
      );
    }

    return user.response;
  }

  const item = await readUserLocalePreference({
    userId: user.userId,
    ldpassUserId: user.ldpassUserId,
    acceptLanguage: request.headers.get('accept-language'),
  });

  return markResponseNoStore(NextResponse.json({ item }));
}

export async function POST(request: NextRequest) {
  const user = await requireActiveLdpassUser(request);
  if (!user.ok) {
    return user.response;
  }

  const body = await request.json();
  const parsed = localePreferenceSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: 'invalid_locale_preference',
        message: formatValidationErrorMessage('语言偏好不符合要求', parsed.error),
        issues: parsed.error.issues,
      },
      { status: 400 },
    );
  }

  const item = await updateUserLocalePreference({
    userId: user.userId,
    ldpassUserId: user.ldpassUserId,
    locale: parsed.data.locale,
    acceptLanguage: request.headers.get('accept-language'),
  });

  return markResponseNoStore(NextResponse.json({ item }));
}
