import assert from 'node:assert/strict';
import test from 'node:test';
import { handleCommand, parseIncomingCommand, splitMultiCommandText } from '../src/commands.mjs';

const base = {
  config: { weather: { city: '上海' } },
  logger: { warn() {} },
  fetchImpl: async () => {
    throw new Error('Unexpected network request');
  },
};

test('解释天气、骰子和计算的问句交给问一问，不执行本地查询', async () => {
  for (const text of [
    '天气是什么',
    '天气查询怎么用',
    '天气预报是什么原理',
    '骰子是什么',
    '掷骰子怎么用',
    '摇骰子有什么用',
    '骰子用法',
    '计算1+2怎么用',
    '计算 1+2 是什么意思',
    '计算器怎么用',
    '随机数是多少',
    '电码是什么',
  ]) {
    const result = await handleCommand({
      ...base,
      text,
      weather: async () => assert.fail(`不应查询天气：${text}`),
    });
    assert.deepEqual(result, { handled: false }, text);
  }
});

test('天气前后缀和时间词保留显式地点，不误查默认城市', async () => {
  for (const [text, expectedCity] of [
    ['天气北京怎么样', '北京'],
    ['天气 北京 如何', '北京'],
    ['天气北京多少度', '北京'],
    ['天气北京今天天气怎么样', '北京'],
    ['天气 上海', '上海'],
    ['天气上海', '上海'],
    ['天气明天北京', '北京'],
    ['天气北京明天', '北京'],
    ['上海天气怎么样', '上海'],
    ['上海今天天气', '上海'],
    ['明天上海天气', '上海'],
  ]) {
    const calls = [];
    const result = await handleCommand({
      ...base,
      text,
      weather: async ({ city }) => {
        calls.push(city);
        return `${city}天气：晴。`;
      },
    });
    assert.equal(result.handled, true, text);
    assert.deepEqual(calls, [expectedCity], text);
    assert.equal(result.reply, `${expectedCity}天气：晴。`, text);
  }
});

test('无地点的天气短问法仍使用配置默认城市', async () => {
  for (const text of ['天气', '天气怎么样', '天气如何', '天气预报', '天气查询', '今天天气']) {
    let askedCity;
    const result = await handleCommand({
      ...base,
      text,
      weather: async ({ city }) => {
        askedCity = city;
        return `${city}天气：晴。`;
      },
    });
    assert.equal(result.handled, true, text);
    assert.equal(askedCity, '上海', text);
  }
});

test('有效的自然算式和骰子继续执行，显式斜杠错误继续返回用法', async () => {
  const calc = await handleCommand({ ...base, text: '计算一下 sqrt(9)+2' });
  assert.equal(calc.reply, '= 5');
  const dice = await handleCommand({ ...base, text: '掷骰子 2d6+1' });
  assert.equal(dice.card?.type, 'dice');
  assert.equal(dice.card.count, 2);
  assert.equal(dice.card.bonus, 1);
  const explicit = await handleCommand({ ...base, text: '/骰子 是什么' });
  assert.equal(explicit.handled, true);
  assert.match(explicit.reply, /用法|失败/);
});

test('自然地铁线别名与地铁线路进入同一处理路径', async () => {
  for (const text of ['地铁线 沈阳 1号线', '地铁线路 沈阳 1号线', '/地铁线 沈阳 1号线']) {
    const calls = [];
    const result = await handleCommand({
      ...base,
      text,
      metro: async ({ command, args }) => {
        calls.push({ command, args });
        return { handled: true, reply: '线路详情' };
      },
    });
    assert.equal(result.reply, '线路详情', text);
    assert.deepEqual(calls, [{ command: 'metroline', args: '沈阳 1号线' }], text);
  }
  assert.equal(parseIncomingCommand('地铁线怎么用'), null);
  assert.equal(parseIncomingCommand('地铁线路是什么'), null);
});

test('每段均为明确自然指令时才启用纯自然批量', () => {
  assert.deepEqual(splitMultiCommandText('计算 1+2\n计算 3+4'), ['计算 1+2', '计算 3+4']);
  assert.deepEqual(splitMultiCommandText('签到；上海天气;新对话'), ['签到', '上海天气', '新对话']);
  assert.deepEqual(splitMultiCommandText('新对话\n计算 1+2'), ['新对话', '计算 1+2']);
  assert.deepEqual(splitMultiCommandText('地铁线 沈阳 1号线\n地铁站 沈阳 青年大街'), [
    '地铁线 沈阳 1号线',
    '地铁站 沈阳 青年大街',
  ]);
  for (const text of [
    '你好\n今天天气不错',
    '计算 1+2\n这是什么意思',
    '骰子是什么；计算 1+2',
    '天气是什么；计算 1+2',
    '计算 1+2',
  ]) {
    assert.equal(splitMultiCommandText(text), null, text);
  }
});

test('带斜杠的混合批量保留未知段，并兼容全角和空行', () => {
  assert.deepEqual(splitMultiCommandText('/算 1+2\n普通问题\n/未知 测试'), [
    '/算 1+2',
    '普通问题',
    '/未知 测试',
  ]);
  assert.deepEqual(splitMultiCommandText('／算 １+２；；\r\n计算 3+4'), ['／算 １+２', '计算 3+4']);
});
