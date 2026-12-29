import assert from 'node:assert/strict';
import test from 'node:test';
import { helpText } from '../src/answer.mjs';
import {
  buildHelpText,
  describePolicy,
  moduleById,
  newGroupModuleDefaults,
  resolveTarget,
} from '../src/modules.mjs';

test('模块和指令别名都能解析', () => {
  assert.equal(resolveTarget('公交')?.module?.id, 'ask.transit');
  assert.equal(resolveTarget('公交与线路')?.module?.id, 'ask.transit');
  assert.equal(resolveTarget('ask.transit')?.module?.id, 'ask.transit');
  assert.equal(resolveTarget('天气')?.type, 'command');
  assert.equal(resolveTarget('天气')?.commandId, 'weather');
  assert.equal(resolveTarget('实用工具')?.module?.id, 'tools');
  assert.equal(resolveTarget('B站')?.module?.id, 'bilibili');
  assert.equal(resolveTarget('进退群')?.module?.id, 'notices');
  assert.equal(resolveTarget('玩家播报')?.module?.id, 'playerEvents');
  assert.equal(resolveTarget('服务器消息')?.module?.id, 'serverMessages');
  assert.equal(resolveTarget('铁路')?.module?.id, 'railway');
  assert.equal(resolveTarget('铁路旅行')?.module?.id, 'railjourney');
  assert.equal(resolveTarget('车次')?.type, 'command');
  assert.equal(resolveTarget('车次')?.commandId, 'train');
  assert.equal(resolveTarget('运维提醒'), null);
  assert.equal(resolveTarget('菜单')?.type, 'always');
  assert.equal(resolveTarget('铁路介绍')?.type, 'always');
  assert.equal(resolveTarget('漫游介绍')?.type, 'always');
  assert.equal(resolveTarget('问一问')?.moduleIds?.length, 6);
  assert.equal(resolveTarget('指令')?.moduleIds?.length, 12);
  assert.equal(resolveTarget('不存在的功能'), null);
});

test('地铁查询注册为独立模块，默认开、可关，/地铁 仍是物料指令', () => {
  const definition = moduleById.get('metroQuery');
  assert.equal(definition?.label, '地铁查询');
  assert.equal(definition?.defaultEnabled, true);
  assert.equal(definition?.group, 'commands');
  assert.deepEqual(definition?.commands, [
    'metroquery',
    'metrostation',
    'metroline',
    'randometrostation',
  ]);
  assert.equal(resolveTarget('地铁查询')?.module?.id, 'metroQuery');
  assert.equal(resolveTarget('地铁站')?.commandId, 'metrostation');
  assert.equal(resolveTarget('地铁线路')?.commandId, 'metroline');
  // 物料盲盒的 /地铁 指令不能被地铁查询覆盖。
  assert.equal(resolveTarget('地铁')?.module?.id, 'materials');
  assert.equal(resolveTarget('地铁')?.module?.id === 'metroQuery', false);
});

test('问一问新增现实查询范围，默认开、可关、别名可解析', () => {
  const definition = moduleById.get('ask.reality');
  assert.equal(definition?.label, '现实查询');
  assert.equal(definition?.editable, true);
  assert.equal(definition?.defaultEnabled, true);
  assert.equal(definition?.group, 'ask');
  for (const alias of ['现实', '现实查询', 'real', 'reality']) {
    assert.equal(resolveTarget(alias)?.module?.id, 'ask.reality', alias);
  }
  // 通用问答不能被“现实”别名误伤。
  assert.equal(resolveTarget('通用问答')?.module?.id, 'ask.general');
});

test('临东服分组只包含四个临东范围，现实和通用问答单列', () => {
  const group = resolveTarget('临东服');
  assert.equal(group?.type, 'group');
  assert.equal(group?.group, 'ask.lindong');
  assert.deepEqual([...group.moduleIds].sort(), [
    'ask.map',
    'ask.operations',
    'ask.server',
    'ask.transit',
  ]);
  assert.equal(resolveTarget('临东服资料')?.module?.id, 'ask.server');
  assert.equal(resolveTarget('现实')?.module?.id, 'ask.reality');
});

test('全部批量组只包含可编辑模块，常驻项不在里面', () => {
  const group = resolveTarget('全部');
  assert.equal(group?.type, 'group');
  assert.equal(group?.group, 'all');
  assert.equal(group.moduleIds.length, 18);
  assert.equal(group.moduleIds.includes('ask.basics'), false);
  assert.equal(group.moduleIds.includes('ask.reality'), true);
  assert.equal(group.moduleIds.includes('tools'), true);
  assert.equal(group.moduleIds.includes('playerEvents'), true);
});

test('问一问默认六个范围都可关（使用说明除外）', () => {
  assert.equal(moduleById.get('ask.basics')?.editable, false);
  for (const id of [
    'ask.server',
    'ask.transit',
    'ask.operations',
    'ask.map',
    'ask.reality',
    'ask.general',
  ]) {
    assert.equal(moduleById.get(id)?.editable, true, id);
    assert.equal(moduleById.get(id)?.defaultEnabled, true, id);
  }
});

test('新群预设关闭临东服四个范围，保留现实查询和通用问答', () => {
  assert.deepEqual(newGroupModuleDefaults, {
    'ask.server': false,
    'ask.transit': false,
    'ask.operations': false,
    'ask.map': false,
    'ask.reality': true,
    'ask.general': true,
  });
});

test('/模块 列表按临东服、现实、通用问答分组展示', () => {
  const policy = {
    modules: Object.fromEntries([...moduleById.keys()].map((id) => [id, true])),
    commands: {},
    locked: new Set(),
  };
  const text = describePolicy(policy);
  assert.match(text, /问一问\n {2}· 使用说明\u3000+常开/u);
  assert.match(text, /临东服\n {2}· 临东服资料\u3000+开/u);
  assert.match(text, /现实\n {2}· 现实查询\u3000+开/u);
  assert.match(text, /通用问答\n {2}· 通用问答\u3000+开/u);
  assert.match(text, /全关/);
});

test('玩家进出和服务器消息默认关闭、按群开启', () => {
  for (const id of ['playerEvents', 'serverMessages']) {
    const definition = moduleById.get(id);
    assert.equal(definition?.defaultEnabled, false, id);
    assert.equal(definition?.optIn, true, id);
  }
});

test('使用说明是常开模块，其它问一问范围都可关', () => {
  assert.equal(moduleById.get('ask.basics')?.editable, false);
  for (const id of ['ask.server', 'ask.transit', 'ask.operations', 'ask.map', 'ask.general']) {
    assert.equal(moduleById.get(id)?.editable, true, id);
  }
});

test('物料盲盒模块注册了全部物料指令并默认开启', () => {
  const definition = moduleById.get('materials');
  assert.equal(definition?.label, '物料盲盒');
  assert.equal(definition?.defaultEnabled, true);
  assert.equal(definition?.group, 'commands');
  assert.deepEqual(definition?.commands, [
    'materials',
    'blindbox',
    'roadsign',
    'buildingsign',
    'stopsign',
    'metro',
    'materialsource',
  ]);
  assert.equal(resolveTarget('物料')?.module?.id, 'materials');
  assert.equal(resolveTarget('数据源')?.module?.id, 'materials');
  assert.equal(resolveTarget('blindbox')?.type, 'command');
  assert.equal(resolveTarget('blindbox')?.moduleId, 'materials');
  assert.equal(resolveTarget('materialsource')?.commandId, 'materialsource');
  // 物料模块关闭时，模块内每条指令都应转为关闭（与 /模块 的展示、帮助一致）。
  const policy = {
    modules: Object.fromEntries([...moduleById.keys()].map((id) => [id, id !== 'materials'])),
    commands: Object.fromEntries(
      definition.commands.map((commandId) => [commandId, commandId === 'materials' ? false : true]),
    ),
    locked: new Set(),
  };
  const helped = buildHelpText(policy, helpText);
  assert.match(helped, /本群未开启：物料盲盒/);
});

test('/模块 列表所有分组使用全角空格对齐状态，保留常开、锁定、可选和部分提示', () => {
  const policy = {
    modules: Object.fromEntries([...moduleById].map(([id, item]) => [id, item.defaultEnabled])),
    commands: { weather: false },
    locked: new Set(['ask.server']),
  };
  const text = describePolicy(policy);
  const rows = text.split('\n').filter((line) => line.startsWith('  · '));
  assert.equal(rows.length, moduleById.size);
  const columns = rows.map((row) => {
    assert.match(row, /^  · \S+\u3000+(常开|开|关)/u);
    return row.search(/常开|开|关/u);
  });
  assert.equal(new Set(columns).size, 1, text);
  assert.match(text, /使用说明\u3000+常开/u);
  assert.match(text, /临东服资料\u3000+开（锁定）/u);
  assert.match(text, /实用工具\u3000+开（部分）/u);
  assert.match(text, /玩家进出播报\u3000+关（可选）/u);
  assert.ok(text.length < 800, '列表不应被机器人截断');
});

test('新群帮助不再把临东服资料当作可用能力介绍', () => {
  const text = buildHelpText({ modules: newGroupModuleDefaults }, helpText);
  assert.doesNotMatch(text, /可以回答临东市服务器|Wiki|回答由站内资料整理/iu);
  assert.match(text, /本群未开启：临东服资料/u);
});

test('有功能关闭时帮助追加本群未开启项', () => {
  const policy = {
    modules: Object.fromEntries([...moduleById.keys()].map((id) => [id, true])),
    commands: { weather: false },
    locked: new Set(),
  };
  policy.modules.tools = false;
  policy.modules['ask.transit'] = false;
  const text = buildHelpText(policy, helpText);
  assert.match(text, /本群未开启：公交与线路、实用工具/);
  assert.match(text, /发送「\/模块」查看开关/);
});

test('全部开启时帮助保持原文', () => {
  const policy = {
    modules: Object.fromEntries([...moduleById.keys()].map((id) => [id, true])),
    commands: {},
    locked: new Set(),
  };
  assert.equal(buildHelpText(policy, helpText), helpText);
});
