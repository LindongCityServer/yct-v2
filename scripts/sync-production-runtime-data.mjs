/**
 * 把生产端的运行时地图配置、交通（线路/站点）与班次数据同步到本地测试环境。
 *
 * 背景：本地 `apps/web/.yct-data` 里的地图空间设置、交通数据修订和班次修订是历史快照。
 * 生产端后续调整过路网吸附容差、站序/站点绑定与班次后，本地快照会与生产端不一致，
 * 典型症状是“原本能沿道路规划的地点变成直线估算”“公交/地铁候选缺失”。
 *
 * 同步方式：调用本地正在运行的 Web 服务的后台接口，复用与管理员页面完全相同的
 * 导入、提交、审核、发布流程；线路与班次数据仍从生产端公开的旧数据源
 * （`YCT_LEGACY_DATA_REMOTE_BASE_URL`，默认 https://yct.shangxiaoguan.top/data）读取，
 * 不会把生产数据写回生产端。
 *
 * 前置条件：
 * - 本地 Web 服务已启动（默认 http://127.0.0.1:3300），且 `YCT_LOCAL_ADMIN_AUTH_ENABLED`
 *   未被关闭（回环地址可用本地管理员登录）；
 * - 已阅读 docs/PRODUCTION_RUNTIME_DATA_SYNC.md，并确认可以修改本地 `.yct-data`。
 *
 * 用法：
 *   node scripts/sync-production-runtime-data.mjs --dry-run   # 只检查差异，不写入
 *   node scripts/sync-production-runtime-data.mjs             # 同步地图设置 + 交通 + 班次
 *   node scripts/sync-production-runtime-data.mjs --skip-schedules
 */

const defaultLocalBase = process.env.YCT_LOCAL_TEST_ORIGIN ?? 'http://127.0.0.1:3300';
const defaultProductionBase = process.env.YCT_PRODUCTION_ORIGIN ?? 'https://yct.shangxiaoguan.top';

function parseArgs(argv) {
  const options = {
    localBase: defaultLocalBase,
    productionBase: defaultProductionBase,
    dryRun: false,
    skipProfile: false,
    skipTransit: false,
    skipSchedules: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    switch (arg) {
      case '--local-base':
        options.localBase = argv[++index];
        break;
      case '--production-base':
        options.productionBase = argv[++index];
        break;
      case '--dry-run':
        options.dryRun = true;
        break;
      case '--skip-profile':
        options.skipProfile = true;
        break;
      case '--skip-transit':
        options.skipTransit = true;
        break;
      case '--skip-schedules':
        options.skipSchedules = true;
        break;
      case '--help':
      case '-h':
        options.help = true;
        break;
      default:
        throw new Error(`未知参数：${arg}`);
    }
  }
  return options;
}

function printUsage() {
  console.log(`同步生产端运行时数据到本地测试环境

用法：
  node scripts/sync-production-runtime-data.mjs [选项]

选项：
  --local-base <url>        本地 Web 服务地址，默认 ${defaultLocalBase}
  --production-base <url>   生产端地址，默认 ${defaultProductionBase}
  --dry-run                 只读取并对比，不写本地数据
  --skip-profile            跳过地图空间设置
  --skip-transit            跳过交通线路/站点数据
  --skip-schedules          跳过班次数据
  --help                    显示帮助

说明：
  - 会调用本地后台接口完成“导入 -> 提交 -> 审核 -> 发布”，与管理员页面行为一致；
  - 本地交通/班次数据由本地服务从生产端公开旧数据源拉取，不写生产端；
  - 运行前请备份本地 apps/web/.yct-data 目录。`);
}

function joinUrl(base, path) {
  return `${base.replace(/\/+$/, '')}${path}`;
}

async function readJson(response) {
  const text = await response.text();
  try {
    return { json: JSON.parse(text), text };
  } catch {
    return { json: undefined, text };
  }
}

function formatErrorBody(body, text) {
  if (body && typeof body === 'object') {
    const message = body.message ?? body.error;
    if (typeof message === 'string' && message.trim()) {
      return message.trim();
    }
  }
  return text.trim().slice(0, 300);
}

async function createLocalAdminSession(localBase) {
  let response;
  try {
    response = await fetch(joinUrl(localBase, '/api/auth/local-admin'), {
      method: 'POST',
      redirect: 'manual',
      headers: { origin: localBase },
    });
  } catch (error) {
    throw new Error(
      `无法连接本地 Web 服务 ${localBase}（${error instanceof Error ? error.message : error}）。请先启动本地服务。`,
    );
  }

  if (response.status !== 303 && response.status !== 200) {
    const { json, text } = await readJson(response);
    throw new Error(
      `本地管理员登录失败（HTTP ${response.status}）：${formatErrorBody(json, text)}。` +
        '请确认 YCT_LOCAL_ADMIN_AUTH_ENABLED 未被关闭，且服务运行在回环地址。',
    );
  }

  const cookies =
    typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  const cookieHeader = cookies
    .map((cookie) => cookie.split(';')[0])
    .filter(Boolean)
    .join('; ');
  if (!cookieHeader) {
    throw new Error('本地管理员登录成功但没有拿到会话 Cookie。');
  }
  return cookieHeader;
}

function createAdminClient(localBase, cookieHeader) {
  const headers = {
    accept: 'application/json',
    cookie: cookieHeader,
    origin: localBase,
  };

  async function request(method, path, body) {
    const response = await fetch(joinUrl(localBase, path), {
      method,
      headers: {
        ...headers,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const { json, text } = await readJson(response);
    return { status: response.status, ok: response.ok, json, text };
  }

  function unwrap(result, action) {
    if (!result.ok) {
      throw new Error(
        `${action}失败（HTTP ${result.status}）：${formatErrorBody(result.json, result.text)}`,
      );
    }
    return result.json;
  }

  return { request, unwrap };
}

async function syncMapSpatialProfile({ admin, productionBase, dryRun }) {
  const [productionResponse, localResponse] = await Promise.all([
    fetch(joinUrl(productionBase, '/api/map/spatial-profile'), {
      headers: { accept: 'application/json' },
    }),
    admin.request('GET', '/api/admin/map/spatial-profile'),
  ]);
  if (!productionResponse.ok) {
    throw new Error(`读取生产端地图空间设置失败（HTTP ${productionResponse.status}）。`);
  }
  const production = unwrapJson(await readJson(productionResponse), '读取生产端地图空间设置');
  const local = admin.unwrap(localResponse, '读取本地地图空间设置');

  const productionTolerance = production.profile?.roadTiming?.junctionSnapTolerance;
  const localTolerance = local.profile?.roadTiming?.junctionSnapTolerance;
  console.log(
    `地图空间设置：junctionSnapTolerance 生产端=${productionTolerance}，本地=${localTolerance}`,
  );
  if (!production.profile) {
    throw new Error('生产端地图空间设置缺少 profile 字段。');
  }
  if (dryRun) {
    console.log('  --dry-run：跳过后台写入');
    return;
  }
  const updated = admin.unwrap(
    await admin.request('PUT', '/api/admin/map/spatial-profile', production.profile),
    '写入本地地图空间设置',
  );
  console.log(
    `  已同步为生产端配置：junctionSnapTolerance=${updated.profile?.roadTiming?.junctionSnapTolerance}`,
  );
}

function unwrapJson(result, action) {
  if (!result.json) {
    throw new Error(`${action}失败：响应不是 JSON。`);
  }
  return result.json;
}

async function publishTransitRevision(admin, revisionId) {
  admin.unwrap(
    await admin.request('POST', `/api/admin/transit/datasets/${revisionId}/submit`, {}),
    '提交线路修订',
  );
  admin.unwrap(
    await admin.request('POST', `/api/admin/transit/datasets/${revisionId}/review`, {
      decision: 'approved',
    }),
    '审核线路修订',
  );
  return admin.unwrap(
    await admin.request('POST', `/api/admin/transit/datasets/${revisionId}/publish`, {}),
    '发布线路修订',
  );
}

async function publishScheduleRevision(admin, revisionId) {
  admin.unwrap(
    await admin.request('POST', `/api/admin/travel/schedule-revisions/${revisionId}/submit`, {}),
    '提交班次修订',
  );
  admin.unwrap(
    await admin.request('POST', `/api/admin/travel/schedule-revisions/${revisionId}/review`, {
      decision: 'approved',
    }),
    '审核班次修订',
  );
  return admin.unwrap(
    await admin.request('POST', `/api/admin/travel/schedule-revisions/${revisionId}/publish`, {}),
    '发布班次修订',
  );
}

async function readProductionPublicLineIds(productionBase) {
  const response = await fetch(joinUrl(productionBase, '/api/v1/public/transit/overview'), {
    headers: { accept: 'application/json' },
  });
  if (!response.ok) {
    throw new Error(`读取生产端公开线路失败（HTTP ${response.status}）。`);
  }
  const payload = await response.json();
  const lines = payload?.data?.lines ?? [];
  return new Set(lines.map((line) => line.id).filter(Boolean));
}

async function syncTransitData({ admin, productionBase, dryRun }) {
  const list = admin.unwrap(
    await admin.request('GET', '/api/admin/transit/datasets'),
    '读取本地线路修订',
  );
  const revisions = Array.isArray(list.items) ? list.items : [];
  console.log(`线路数据：本地已有 ${revisions.length} 个修订。`);
  if (dryRun) {
    console.log('  --dry-run：跳过线路导入');
    return;
  }

  const productionLineIds = await readProductionPublicLineIds(productionBase);
  const imported = admin.unwrap(
    await admin.request('POST', '/api/admin/transit/datasets', { sourceProviderId: 'legacy-yct' }),
    '从生产端旧数据源导入线路',
  );
  const revisionId = imported.revisionId;
  if (!revisionId) {
    throw new Error('线路导入响应缺少 revisionId。');
  }
  const errorCount = imported.validation?.errorCount ?? 0;
  const warnings = imported.validation?.warnings?.length ?? 0;
  console.log(`  已导入修订 ${revisionId}（校验错误 ${errorCount}，警告 ${warnings}）`);
  if (errorCount > 0) {
    throw new Error('导入的线路数据存在校验错误，已停止发布。请在后台查看校验问题。');
  }

  // 旧数据源可能已经包含尚未在生产端发布的新线路；只把生产端当前公开的线路发布到本地，
  // 其余线路按生产端口径归档，保证本地导航候选与生产端一致。
  const archiveLineIds = (imported.lines ?? [])
    .map((line) => line.sourceId)
    .filter((sourceId) => sourceId && !productionLineIds.has(sourceId));
  if (archiveLineIds.length > 0) {
    admin.unwrap(
      await admin.request('POST', `/api/admin/transit/datasets/${revisionId}/lines/approval`, {
        lineSourceIds: archiveLineIds,
        action: 'archive',
        reason: '同步生产端公开线路集合',
      }),
      '按生产端公开线路集合归档多余线路',
    );
    console.log(`  已归档 ${archiveLineIds.length} 条生产端未公开的线路`);
  }

  const published = await publishTransitRevision(admin, revisionId);
  console.log(`  已发布线路修订 ${revisionId}，状态=${published.status ?? published.revisionId}`);
}

async function syncScheduleData({ admin, dryRun }) {
  const list = admin.unwrap(
    await admin.request('GET', '/api/admin/travel/schedule-revisions'),
    '读取本地班次修订',
  );
  const revisions = Array.isArray(list.items) ? list.items : [];
  console.log(`班次数据：本地已有 ${revisions.length} 个修订。`);
  if (dryRun) {
    console.log('  --dry-run：跳过班次导入');
    return;
  }

  const imported = admin.unwrap(
    await admin.request('POST', '/api/admin/travel/schedule-revisions', {
      sourceProviderId: 'runtime-travel-schedules',
    }),
    '从当前数据源导入班次',
  );
  const revisionId = imported.revisionId;
  if (!revisionId) {
    throw new Error('班次导入响应缺少 revisionId。');
  }
  const errorCount = imported.validation?.errorCount ?? 0;
  console.log(`  已导入修订 ${revisionId}（校验错误 ${errorCount}）`);
  if (errorCount > 0) {
    throw new Error('导入的班次数据存在校验错误，已停止发布。请在后台查看校验问题。');
  }
  const published = await publishScheduleRevision(admin, revisionId);
  console.log(`  已发布班次修订 ${revisionId}，状态=${published.status ?? published.revisionId}`);
}

async function verifyPublicData({ localBase, productionBase }) {
  const summaries = new Map();
  for (const [label, base] of [
    ['本地', localBase],
    ['生产端', productionBase],
  ]) {
    const [transit, schedules] = await Promise.all([
      fetch(joinUrl(base, '/api/v1/public/transit/overview'), {
        headers: { accept: 'application/json' },
      })
        .then((response) => (response.ok ? response.json() : undefined))
        .catch(() => undefined),
      fetch(joinUrl(base, '/api/v1/public/travel/schedules'), {
        headers: { accept: 'application/json' },
      })
        .then((response) => (response.ok ? response.json() : undefined))
        .catch(() => undefined),
    ]);
    const lines = transit?.data?.lines ?? [];
    summaries.set(label, {
      lineIds: new Set(lines.map((line) => line.id)),
      lineText: (transit?.data?.summary ?? [])
        .map((entry) => `${entry.mode}=${entry.lineCount}`)
        .join(' '),
      serviceCount: schedules?.data?.services?.length ?? '?',
      tripCount: schedules?.data?.trips?.length ?? '?',
    });
  }

  const local = summaries.get('本地');
  const production = summaries.get('生产端');
  console.log('\n公开数据核对');
  for (const label of ['本地', '生产端']) {
    const summary = summaries.get(label);
    console.log(
      `  ${label}：线路 ${summary.lineText || '不可用'}；班次服务 ${summary.serviceCount} 个 / 行程 ${summary.tripCount} 班`,
    );
  }
  if (local && production) {
    const localOnly = [...local.lineIds].filter((id) => !production.lineIds.has(id));
    const productionOnly = [...production.lineIds].filter((id) => !local.lineIds.has(id));
    if (localOnly.length === 0 && productionOnly.length === 0) {
      console.log('  线路集合：与生产端公开线路完全一致');
    } else {
      if (localOnly.length > 0) {
        console.log(`  仅本地有：${localOnly.join(', ')}`);
      }
      if (productionOnly.length > 0) {
        console.log(`  仅生产端有：${productionOnly.join(', ')}`);
      }
    }
  }
  console.log(
    '  说明：班次服务的分组方式可能因生产端已发布修订的手工调整而不同；' +
      '差异应以生产后台的已发布修订为准。',
  );
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printUsage();
    return;
  }

  console.log(`本地环境：${options.localBase}`);
  console.log(`生产环境：${options.productionBase}${options.dryRun ? '（dry-run，不写入）' : ''}`);

  const cookieHeader = await createLocalAdminSession(options.localBase);
  const admin = createAdminClient(options.localBase, cookieHeader);
  admin.unwrap(await admin.request('GET', '/api/admin/transit/datasets'), '校验本地管理员会话');
  console.log('本地管理员会话：OK');

  if (!options.skipProfile) {
    await syncMapSpatialProfile({
      admin,
      productionBase: options.productionBase,
      dryRun: options.dryRun,
    });
  }
  if (!options.skipTransit) {
    await syncTransitData({ admin, dryRun: options.dryRun });
  }
  if (!options.skipSchedules) {
    await syncScheduleData({ admin, dryRun: options.dryRun });
  }
  await verifyPublicData({
    localBase: options.localBase,
    productionBase: options.productionBase,
  });

  console.log(
    options.dryRun
      ? '\n检查完成（dry-run，未写入）。去掉 --dry-run 即可同步。'
      : '\n同步完成。刷新浏览器并重新打开地图导航即可按生产端数据规划路线。',
  );
}

main().catch((error) => {
  console.error(`\n同步失败：${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
});
