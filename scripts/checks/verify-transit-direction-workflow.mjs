import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

test('direction labels survive line edits, station reorder and publication', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'yct-direction-workflow-'));
  const env = {
    YCT_RUNTIME_ROOT: directory,
    YCT_TRANSIT_DATA_STORE_PATH: path.join(directory, 'transit.json'),
    YCT_EVENT_OUTBOX_STORE_PATH: path.join(directory, 'outbox.json'),
    // Submitting a line must not enqueue or send real admin notifications.
    YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN: '',
  };
  const original = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  try {
    const { saveTransitLine, updateTransitLineStationOrder, updateTransitLineApprovalStatus } =
      await import('../../apps/web/lib/transit-data-workflow.ts');
    const { createTransitDataRevision, findTransitDataRevision } =
      await import('../../apps/web/lib/transit-data-store.ts');
    const { readPublishedTransitEntitySnapshot } =
      await import('../../apps/web/lib/published-transit-read-model.ts');
    const { buildTransitOverview } = await import('../../apps/web/lib/legacy-transit.ts');
    const actorId = 'tester';
    const stations = [
      { sourceId: 'a', name: '甲站', aliases: [], x: 0, z: 0 },
      { sourceId: 'b', name: '乙站', aliases: [], x: 100, z: 0 },
      { sourceId: 'c', name: '丙站', aliases: [], x: 100, z: 100 },
    ];
    const stationSourceIds = ['a', 'b', 'c', 'a'];
    const labels = { up: '外环', down: '内环' };
    const loop = {
      sourceId: 'loop',
      mode: 'bus',
      name: '环线',
      operationStatus: 'operating',
      circularDirection: 'clockwise',
      directionLabels: labels,
      stationSourceIds,
      stops: stationSourceIds.map((stationSourceId, i) => ({ stationSourceId, sequence: i + 1 })),
    };
    const visits = ['a', 'b', 'c', 'b', 'a'];
    const platform = { scope: 'down', markerId: 'platform-2', label: '乙站二号站台' };
    const waypoint = {
      x: 42,
      z: 20,
      direction: 'up',
      boundPoiMarkerId: 'via',
      boundPoiLabel: '路口',
    };
    const via = {
      ...loop,
      sourceId: 'via',
      name: '途经线',
      routeMode: 'road',
      stationSourceIds: visits,
      stops: visits.map((stationSourceId, index) => ({
        stationSourceId,
        sequence: index + 1,
        oneWay: index === 1 ? 'up' : undefined,
        stopDirections: { down: index !== 1, up: index !== 3 },
        stopLocationRefs: index === 3 ? [platform] : [],
      })),
      routeNodes: visits.map((stationSourceId, index) => ({
        kind: 'station',
        stationSourceId,
        direction: index === 1 ? 'up' : 'both',
      })),
      segmentPaths: [
        {
          fromStationSourceId: 'a',
          toStationSourceId: 'b',
          mode: 'road',
          operationStatus: 'operating',
          travelMinutes: 3,
          waypoints: [waypoint],
        },
      ],
    };
    via.routeNodes.splice(1, 0, { kind: 'waypoint', ...waypoint });
    const historical = {
      ...via,
      sourceId: 'historical',
      name: '旧站序',
      stops: visits.map((stationSourceId, sequence) => ({ stationSourceId, sequence })),
      routeNodes: [via.routeNodes[0], ...via.routeNodes],
    };
    const { revisionId } = await createTransitDataRevision({
      actorId,
      snapshot: {
        sourceProviderId: 'fixture',
        sourcePath: 'fixture',
        sourceFiles: [],
        summary: [{ mode: 'bus', label: '公交', lineCount: 3, stationCount: 3 }],
        lines: [loop, via, historical],
        stations,
      },
      validation: { errorCount: 0, warningCount: 0, issues: [] },
    });
    const readLine = async (id) =>
      (await findTransitDataRevision(revisionId)).lines.find((line) => line.sourceId === id);
    await t.test(
      'timetable-only edits preserve mismatched historical nodes and original stop numbering',
      async () => {
        const result = await saveTransitLine({
          revisionId,
          actorId,
          lineSourceId: historical.sourceId,
          patch: {
            mode: historical.mode,
            name: historical.name,
            stationSourceIds: visits,
            departureTimesByDirection: { up: ['07:45'] },
          },
        });
        assert.equal(result.ok, true, result.message);
        const after = await readLine(historical.sourceId);
        assert.deepEqual(after.departureTimesByDirection.up, ['07:45']);
        assert.deepEqual(after.routeNodes, historical.routeNodes);
        assert.deepEqual(after.stops, historical.stops);
        assert.deepEqual(after.segmentPaths, historical.segmentPaths);
        assert.deepEqual(after.directionLabels, historical.directionLabels);
      },
    );
    const saveVia = async (extra) => {
      const result = await saveTransitLine({
        revisionId,
        actorId,
        lineSourceId: via.sourceId,
        patch: { mode: via.mode, name: via.name, stationSourceIds: visits, ...extra },
      });
      assert.equal(result.ok, true, result.message);
      return readLine(via.sourceId);
    };
    await t.test(
      'label-only edits retain waypoints, segment geometry, POI links and visit restrictions',
      async () => {
        const before = await readLine(via.sourceId);
        const after = await saveVia({ directionLabels: { down: '经路口' } });
        assert.equal(after.directionLabels.down, '经路口');
        assert.deepEqual(after.stops, before.stops);
        assert.deepEqual(after.routeNodes, before.routeNodes);
        assert.deepEqual(after.segmentPaths, before.segmentPaths);
      },
    );
    await t.test(
      'a legacy sparse timetable save does not copy a platform to another visit',
      async () => {
        const after = await saveVia({
          departureTimesByDirection: { up: ['07:30'] },
          stopLocationRefs: [{ stationSourceId: 'b', refs: [platform] }],
        });
        assert.deepEqual(
          after.stops.map((stop) => stop.stopLocationRefs ?? []),
          [[], [], [], [platform], []],
        );
      },
    );
    await t.test(
      'full stop location lists can move and explicitly clear individual bindings',
      async () => {
        const after = await saveVia({
          stopLocationRefs: visits.map((stationSourceId, index) => ({
            stationSourceId,
            refs: index === 1 ? [platform] : [],
          })),
        });
        assert.deepEqual(
          after.stops.map((stop) => stop.stopLocationRefs),
          [[], [platform], [], [], []],
        );
      },
    );
    await t.test('an explicit empty stop location list removes all bindings', async () => {
      const after = await saveVia({ stopLocationRefs: [] });
      assert.ok(after.stops.every((stop) => stop.stopLocationRefs === undefined));
    });
    const created = await saveTransitLine({
      revisionId,
      actorId,
      patch: {
        mode: 'bus',
        name: '新线',
        operationStatus: 'operating',
        stationSourceIds: ['a', 'b'],
        directionLabels: { down: ' 往乙站 ', up: ' 往甲站 ' },
      },
    });
    assert.equal(created.ok, true, created.message);
    const newLineId = created.revision.lines.find((line) => line.name === '新线').sourceId;
    assert.deepEqual((await readLine(newLineId)).directionLabels, { down: '往乙站', up: '往甲站' });

    const target = { revisionId, actorId, lineSourceId: loop.sourceId };
    const reordered = ['a', 'c', 'b', 'a'];
    const order = await updateTransitLineStationOrder({ ...target, stationSourceIds: reordered });
    assert.equal(order.ok, true, order.message);
    const afterOrder = await readLine(loop.sourceId);
    assert.deepEqual(afterOrder.stationSourceIds, reordered);
    assert.deepEqual(afterOrder.directionLabels, labels);
    assert.equal(afterOrder.circularDirection, loop.circularDirection);

    const patch = {
      mode: loop.mode,
      name: '环线新名',
      operationStatus: loop.operationStatus,
      stationSourceIds: reordered,
    };
    const save = async (extra) => {
      const result = await saveTransitLine({ ...target, patch: { ...patch, ...extra } });
      assert.equal(result.ok, true, result.message);
      const line = await readLine(loop.sourceId);
      assert.equal(line.circularDirection, loop.circularDirection);
      return line.directionLabels;
    };
    assert.deepEqual(await save({}), labels);
    assert.equal((await readLine(loop.sourceId)).name, patch.name);
    assert.deepEqual(await save({ directionLabels: { down: ' 顺行 ' } }), {
      down: '顺行',
      up: '外环',
    });
    assert.deepEqual(await save({ directionLabels: { up: '  ' } }), { down: '顺行' });
    assert.equal(await save({ directionLabels: { down: '' } }), undefined);
    const finalLabels = { down: '经丙站', up: '经乙站' };
    assert.deepEqual(await save({ directionLabels: finalLabels }), finalLabels);
    assert.deepEqual(await save({ directionLabels: { up: ' 经乙站 ' } }), finalLabels);

    // Same stop ID twice, but a different one-way restriction on the first visit only.
    const repeatedStops = ['a', 'b', 'c', 'b', 'a'];
    const repeat = await saveTransitLine({
      revisionId,
      actorId,
      lineSourceId: newLineId,
      patch: {
        mode: 'bus',
        name: '新线',
        stationSourceIds: repeatedStops,
        routeNodes: repeatedStops.map((stationSourceId, i) => ({
          kind: 'station',
          stationSourceId,
          direction: i === 1 ? 'up' : 'both',
        })),
        oneWayStops: [{ stationSourceId: 'b', oneWay: 'up' }],
        directionLabels: { down: '经丙站' },
      },
    });
    assert.equal(repeat.ok, true, repeat.message);
    const repeated = await readLine(newLineId);
    assert.deepEqual(repeated.stationSourceIds, repeatedStops);
    assert.deepEqual(
      repeated.stops.map((stop) => stop.oneWay),
      [undefined, 'up', undefined, undefined, undefined],
    );
    const repeatedTarget = { revisionId, actorId, lineSourceId: newLineId };
    const legacyPatch = {
      name: repeated.name,
      mode: repeated.mode,
      stationSourceIds: repeatedStops,
      // Older workbenches send only restricted stops, with no routeNodes.
      oneWayStops: [{ stationSourceId: 'b', oneWay: 'up' }],
      stopDirections: repeatedStops.map((stationSourceId, index) => ({
        stationSourceId,
        down: index !== 1,
        up: index !== 3,
      })),
      departureTimesByDirection: { up: ['08:00'] },
    };
    const legacy = await saveTransitLine({ ...repeatedTarget, patch: legacyPatch });
    assert.equal(legacy.ok, true, legacy.message);
    const checkVisits = async (ids, expectedOneWay) => {
      const saved = await readLine(newLineId);
      assert.deepEqual(saved.stationSourceIds, ids);
      assert.deepEqual(
        saved.stops.map((stop) => stop.oneWay),
        expectedOneWay,
      );
      assert.deepEqual(
        saved.routeNodes.filter((node) => node.kind === 'station').map((node) => node.direction),
        expectedOneWay.map((value) => value ?? 'both'),
      );
      assert.deepEqual(
        saved.stops
          .filter((stop) => stop.stationSourceId === 'b')
          .map((stop) => stop.stopDirections),
        [
          { down: false, up: true },
          { down: true, up: false },
        ],
      );
      assert.deepEqual(saved.directionLabels, repeated.directionLabels);
    };
    await checkVisits(repeatedStops, [undefined, 'up', undefined, undefined, undefined]);
    const moved = ['a', 'c', 'b', 'b', 'a'];
    const move = await updateTransitLineStationOrder({
      ...repeatedTarget,
      stationSourceIds: moved,
    });
    assert.equal(move.ok, true, move.message);
    await checkVisits(moved, [undefined, undefined, 'up', undefined, undefined]);

    // A single, unambiguous stop still honors the legacy oneWayStops field over a stale node.
    const ordinary = await saveTransitLine({
      ...repeatedTarget,
      patch: {
        ...legacyPatch,
        routeNodes: repeated.routeNodes,
        oneWayStops: [{ stationSourceId: 'c', oneWay: 'down' }],
      },
    });
    assert.equal(ordinary.ok, true, ordinary.message);
    assert.equal((await readLine(newLineId)).stops[2].oneWay, 'down');
    const before = await readFile(env.YCT_TRANSIT_DATA_STORE_PATH, 'utf8');
    const invalid = await saveTransitLine({
      ...target,
      patch: { ...patch, directionLabels: { up: '长'.repeat(41) } },
    });
    assert.equal(invalid.status, 400);
    assert.equal(await readFile(env.YCT_TRANSIT_DATA_STORE_PATH, 'utf8'), before);
    const { records } = JSON.parse(await readFile(env.YCT_EVENT_OUTBOX_STORE_PATH, 'utf8'));
    const [orderFields, ...edits] = records
      .filter(
        (record) =>
          record.type === 'TransitDataRevisionLineUpdated' &&
          record.event.payload.lineSourceId === loop.sourceId,
      )
      .map((record) => record.event.payload.changedFields);
    assert.ok(orderFields.includes('stationSourceIds'));
    assert.ok(!orderFields.includes('directionLabels'));
    // Only the rename and four effective label edits should emit updates after the reorder.
    assert.deepEqual(edits, [
      ['name'],
      ['directionLabels'],
      ['directionLabels'],
      ['directionLabels'],
      ['directionLabels'],
    ]);

    assert.equal(await readPublishedTransitEntitySnapshot(), undefined);
    for (const action of ['submit', 'approve', 'publish']) {
      const result = await updateTransitLineApprovalStatus({ ...target, action });
      assert.equal(result.ok, true, result.message ?? action);
    }
    const snapshot = await readPublishedTransitEntitySnapshot();
    assert.deepEqual(
      snapshot.lines.map((line) => line.sourceId),
      [loop.sourceId],
    );
    assert.deepEqual(snapshot.lines[0].directionLabels, finalLabels);
    assert.equal(snapshot.lines[0].circularDirection, loop.circularDirection);
    const overview = buildTransitOverview(snapshot, {
      status: 'ready',
      generatedAt: new Date().toISOString(),
    });
    assert.deepEqual(overview.lines[0].directionLabels, finalLabels);
    assert.equal(overview.lines[0].circularDirection, loop.circularDirection);
  } finally {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(directory, { recursive: true, force: true });
  }
});
