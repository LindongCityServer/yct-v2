import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

test('新区线路、站点和 POI 同步保存与联合审核', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'yct-station-pois-'));
  const env = {
    YCT_RUNTIME_ROOT: root,
    YCT_TRANSIT_DATA_STORE_PATH: path.join(root, 'lines.json'),
    YCT_POI_SUBMISSION_STORE_PATH: path.join(root, 'points.json'),
    YCT_POI_CONFLICT_DECISION_STORE_PATH: path.join(root, 'conflicts.json'),
    YCT_EVENT_OUTBOX_STORE_PATH: path.join(root, 'outbox.json'),
    YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN: '',
  };
  const before = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(async () => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  });
  const { saveTransitLine, updateTransitLineApprovalStatus, updateTransitLineApprovalStatuses } =
    await import('../../apps/web/lib/transit-data-workflow.ts');
  const { createTransitDataRevision, findTransitDataRevision } =
    await import('../../apps/web/lib/transit-data-store.ts');
  const {
    createPoiSubmissionByAdmin,
    reviewPoiSubmission,
    publishPoiSubmission,
    archivePoiSubmissionByAdmin,
  } = await import('../../apps/web/lib/poi-submission-workflow.ts');
  const { listPoiSubmissions, listPublishedPublicPoiSubmissions, findLocalPoiSubmission } =
    await import('../../apps/web/lib/poi-submission-store.ts');
  const { transitLineDraftSchema, transitLineApprovalActionSchema } =
    await import('../../packages/schemas/src/transit.ts');
  const { getAppEventBus } = await import('../../apps/web/lib/app-event-bus.ts');
  const { runTransitPoiTransaction } =
    await import('../../apps/web/lib/transit-poi-transaction.ts');
  const { getStationPoiCategoryId } = await import('../../apps/web/lib/transit-station-mode.ts');
  const actorId = 'editor';
  const { revisionId } = await createTransitDataRevision({
    actorId,
    snapshot: {
      sourceProviderId: 'fixture',
      sourcePath: 'fixture',
      sourceFiles: [],
      summary: [],
      lines: [],
      stations: [],
    },
    validation: { errorCount: 0, warningCount: 0, issues: [] },
  });
  const existing = (
    await createPoiSubmissionByAdmin({
      title: '老城',
      categoryId: 'bus-stop',
      geometry: { type: 'Point', coordinates: [0, 0] },
      actorId: 'another',
    })
  ).submission;
  const markerId = `poi-${existing.id}`;
  const patch = transitLineDraftSchema.parse({
    name: '新区 1 路',
    mode: 'bus',
    clientMutationId: 'first-save',
    operationStatus: 'planned',
    stationSourceIds: ['draft:a', 'draft:b', 'draft:c', 'draft:d', 'draft:a'],
    stationDrafts: [
      { clientId: 'a', name: '新区', x: 0, z: -7 },
      { clientId: 'b', name: '学校', x: 2, z: 3, createPoi: true },
      {
        clientId: 'c',
        name: '老城',
        x: 0,
        z: 0,
        createPoi: true,
        boundPoiRefs: [{ markerId, label: '过期名称', categoryId: 'metro-station' }],
      },
      { clientId: 'd', name: '停靠点', x: 4, z: 5, createPoi: false },
    ],
  });
  const save = () => saveTransitLine({ actorId, revisionId, patch });
  const events = [];
  getAppEventBus().subscribe('PoiPublished', async (event) => {
    events.push([
      event.payload.poiId,
      (await findTransitDataRevision(revisionId)).lines[0].approvalStatus,
    ]);
  });
  await t.test('新建、显式关闭、选择已有点、环线重复站与并发重试', async () => {
    const [first, second] = await Promise.all([save(), save()]);
    assert.ok(first.ok, first.message);
    assert.ok(second.ok, second.message);
    const { lines, stations } = await findTransitDataRevision(revisionId);
    assert.equal(lines.length, 1);
    assert.equal(stations.length, 4);
    assert.equal(lines[0].stationSourceIds[0], lines[0].stationSourceIds.at(-1));
    assert.equal((await listPoiSubmissions()).length, 3);
    assert.equal((await listPublishedPublicPoiSubmissions()).length, 0);
    for (const station of stations.slice(0, 2)) {
      assert.equal(station.createdPoiLineSourceId, lines[0].sourceId);
      const point = await findLocalPoiSubmission(station.createdPoiId);
      assert.equal(station.boundPoiMarkerId, `poi-${point.id}`);
      assert.equal(point.title, station.name);
      assert.equal(point.categoryId, 'bus-stop');
      assert.equal(point.status, 'draft');
      assert.deepEqual(point.geometry, { type: 'Point', coordinates: [station.x, station.z] });
    }
    assert.equal(stations[2].boundPoiLabel, '老城');
    assert.equal(stations[2].createdPoiId, undefined);
    assert.equal(stations[3].boundPoiMarkerId, undefined);
    assert.deepEqual(
      ['metro', 'tram', 'railway', 'ferry', 'coach', 'custom'].map(getStationPoiCategoryId),
      [
        'metro-station',
        'tram-station',
        'railway-station',
        'ferry-port',
        'coach-station',
        'map-marker',
      ],
    );
  });
  const { lines, stations } = await findTransitDataRevision(revisionId);
  const expectedPoiIds = stations.flatMap((s) => s.createdPoiId ?? []);
  const target = { actorId: 'reviewer', revisionId, lineSourceId: lines[0].sourceId };
  const approve = () =>
    updateTransitLineApprovalStatus({
      ...target,
      ...transitLineApprovalActionSchema.parse({ action: 'approve_publish', expectedPoiIds }),
    });
  await t.test('再次移动站点同步草稿；后续校验失败时两个仓储均不落盘', async () => {
    const move = (x, stationSourceIds) =>
      saveTransitLine({
        ...target,
        patch: transitLineDraftSchema.parse({
          name: patch.name,
          mode: 'bus',
          operationStatus: 'planned',
          stationSourceIds,
          stationUpdates: [{ stationSourceId: stations[0].sourceId, x, z: -7 }],
        }),
      });
    assert.ok((await move(42, lines[0].stationSourceIds)).ok);
    assert.equal((await move(100, [stations[0].sourceId, 'nonexistent'])).ok, false);
    assert.equal((await findTransitDataRevision(revisionId)).stations[0].x, 42);
    assert.deepEqual(
      (await findLocalPoiSubmission(expectedPoiIds[0])).geometry.coordinates,
      [42, -7],
    );
  });
  await t.test('审批范围变化或独立投稿仍在待审时不越权、不部分提交', async () => {
    assert.equal(
      (
        await updateTransitLineApprovalStatus({
          ...target,
          action: 'approve_publish',
          expectedPoiIds: [],
        })
      ).ok,
      false,
    );
    assert.equal((await approve()).ok, false);
    assert.equal((await findLocalPoiSubmission(existing.id)).status, 'pending_review');
    assert.equal((await findLocalPoiSubmission(expectedPoiIds[0])).status, 'draft');
    assert.equal(events.length, 0);
    await reviewPoiSubmission({ poiId: existing.id, actorId: 'other', decision: 'approved' });
  });
  await t.test('联合发布受现有重复地点决策约束，失败不留下部分发布或事件', async () => {
    const file = env.YCT_POI_CONFLICT_DECISION_STORE_PATH;
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        decisions: [{ submissionId: expectedPoiIds[1], decision: 'duplicate' }],
      }),
    );
    const result = await approve();
    assert.equal(result.ok, false);
    assert.match(result.message, /学校/);
    assert.equal((await findTransitDataRevision(revisionId)).lines[0].approvalStatus, 'imported');
    assert.equal((await findLocalPoiSubmission(expectedPoiIds[0])).status, 'draft');
    assert.equal(events.length, 0);
    await writeFile(file, JSON.stringify({ version: 1, decisions: [] }));
  });
  await t.test('正常送审联动、过审状态实时复核，重复请求跳过已完成步骤', async () => {
    assert.ok((await updateTransitLineApprovalStatus({ ...target, action: 'submit' })).ok);
    assert.equal((await findLocalPoiSubmission(expectedPoiIds[0])).status, 'pending_review');
    await reviewPoiSubmission({ poiId: expectedPoiIds[0], actorId: 'other', decision: 'approved' });
    await updateTransitLineApprovalStatus({ ...target, action: 'approve' });
    assert.equal(
      (
        await updateTransitLineApprovalStatuses({
          ...target,
          lineSourceIds: [target.lineSourceId],
          action: 'publish',
        })
      ).ok,
      false,
    );
    const result = await approve();
    assert.ok(result.ok, result.message);
    assert.ok((await approve()).ok);
    assert.equal(result.revision.lines[0].approvalStatus, 'published');
    assert.equal((await findLocalPoiSubmission(expectedPoiIds[0])).reviewedBy, 'other');
    assert.equal((await findLocalPoiSubmission(existing.id)).status, 'approved');
    assert.equal(events.length, 2);
    assert.ok(events.every(([, status]) => status === 'published'));
    assert.equal((await listPublishedPublicPoiSubmissions()).length, 2);
  });
  await t.test('外部更新已发布或归档后重新保存，异常中断不留数据', async () => {
    await publishPoiSubmission({ poiId: existing.id, actorId });
    const args = { actorId, revisionId, patch: { ...patch, clientMutationId: 'second-save' } };
    const prior = await readFile(env.YCT_POI_SUBMISSION_STORE_PATH, 'utf8');
    await assert.rejects(
      runTransitPoiTransaction(async () => {
        assert.ok((await saveTransitLine(args)).ok);
        throw new Error('interrupt');
      }),
      /interrupt/,
    );
    assert.equal(await readFile(env.YCT_POI_SUBMISSION_STORE_PATH, 'utf8'), prior);
    assert.equal((await findTransitDataRevision(revisionId)).lines.length, 1);
    await archivePoiSubmissionByAdmin({ poiId: existing.id, actorId });
    assert.match((await saveTransitLine(args)).message, /归档/);
    assert.equal((await listPoiSubmissions()).length, 3);
  });
  await t.test('全新线路直接一键送审、通过并发布，已选线路级停靠点不重复建点', async () => {
    const result = await saveTransitLine({
      actorId,
      revisionId,
      patch: {
        name: '新区 2 路',
        mode: 'bus',
        operationStatus: 'operating',
        stationSourceIds: ['draft:a', 'draft:b'],
        stationDrafts: patch.stationDrafts.slice(0, 2),
        stopLocationRefs: [
          {
            stationSourceId: 'draft:b',
            refs: [
              { markerId: 'static-stop', label: '原站', categoryId: 'bus-stop', scope: 'both' },
            ],
          },
        ],
      },
    });
    assert.ok(result.ok, result.message);
    const lineSourceId = result.revision.lines.at(-1).sourceId;
    const ids = result.revision.stations
      .filter((s) => s.createdPoiLineSourceId === lineSourceId)
      .map((s) => s.createdPoiId);
    assert.equal(ids.length, 1);
    const published = await updateTransitLineApprovalStatus({
      ...target,
      lineSourceId,
      action: 'approve_publish',
      expectedPoiIds: ids,
    });
    assert.ok(published.ok, published.message);
    const line = published.revision.lines.at(-1);
    assert.equal(line.approvalStatus, 'published');
    assert.equal(line.reviewedBy, 'reviewer');
    assert.ok(line.submittedAt && line.publishedAt);
    assert.equal((await findLocalPoiSubmission(ids[0])).status, 'published');
  });
  await t.test('模拟双文件提交中断，下一次读取前恢复一致快照', async () => {
    const transitPath = env.YCT_TRANSIT_DATA_STORE_PATH;
    const poiPath = env.YCT_POI_SUBMISSION_STORE_PATH;
    const transit = await readFile(transitPath, 'utf8');
    const poi = await readFile(poiPath, 'utf8');
    await writeFile(
      `${transitPath}.poi-rollback`,
      JSON.stringify({ transitPath, poiPath, transit, poi }),
    );
    await writeFile(poiPath, JSON.stringify({ version: 1, submissions: [] }));
    assert.equal((await listPoiSubmissions()).length, JSON.parse(poi).submissions.length);
    assert.equal(await readFile(transitPath, 'utf8'), transit);
    assert.equal(await readFile(poiPath, 'utf8'), poi);
    await assert.rejects(readFile(`${transitPath}.poi-rollback`), { code: 'ENOENT' });
  });
});
