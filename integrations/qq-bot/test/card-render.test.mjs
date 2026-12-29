import assert from 'node:assert/strict';
import test from 'node:test';
import { renderCardPng } from '../src/card-render.mjs';
import { buildQqBotCardSvg, normalizeCard } from '../src/card-renderer.mjs';

test('天气卡片按零下气温显示，不再退回占位符', () => {
  const svg = buildQqBotCardSvg({
    type: 'weather',
    place: '瓦房店市',
    date: '2026-11-20',
    updated: '11-20 07:01 更新',
    current: { temp: '-5', condition: '多云', feels: '', humidity: '59', wind: '北风 5级' },
    days: [{ label: '今天', low: '-5', high: '2', condition: '多云' }],
    footer: '数据来自公开天气服务',
  });
  assert.match(svg, />-5°</u);
  assert.doesNotMatch(svg, /--°/u);
});

test('天气卡片缺少气温时用占位符代替大号 --°', () => {
  const svg = buildQqBotCardSvg({
    type: 'weather',
    place: '瓦房店市',
    date: '2026-11-20',
    updated: '',
    current: { temp: '--', condition: '天气未知', feels: '', humidity: '', wind: '' },
    days: [],
    footer: '数据来自公开天气服务',
  });
  assert.doesNotMatch(svg, /--°/u);
  assert.match(svg, />—</u);
});

test('负两位数温度把天气描述右移，避免压在大号温度上', () => {
  const svg = buildQqBotCardSvg({
    type: 'weather',
    place: '瓦房店市',
    date: '2026-11-20',
    updated: '',
    current: { temp: '-15', condition: '多云', feels: '', humidity: '', wind: '' },
    days: [],
    footer: '数据来自公开天气服务',
  });
  assert.match(svg, /-15°/u);
  const match = /<text x="([\d.]+)" y="122" font-size="30"[^>]*>多云<\/text>/u.exec(svg);
  assert.ok(match);
  assert.ok(Number(match[1]) > 250);
});

test('天气卡片显示预警、日出日落和夜间标签', () => {
  const svg = buildQqBotCardSvg({
    type: 'weather',
    place: '上海市浦东新区',
    date: '2026-11-24',
    updated: '11-24 20:00更新',
    current: { temp: '8', condition: '晴', feels: '5', humidity: '76', wind: '西北风 3级' },
    days: [{ label: '今天', low: '6', high: '12', condition: '晴' }],
    alerts: [{ title: '上海市气象台发布大风蓝色预警信号', level: '蓝色', issuedAt: '11-24 10:00' }],
    sun: { sunrise: '06:32', sunset: '16:58', phase: 'night' },
  });
  assert.match(svg, /上海市气象台发布大风蓝色预警信号/u);
  assert.match(svg, /11-24 10:00 发布 · 蓝色预警/u);
  assert.match(svg, /日出 06:32 · 日落 16:58/u);
  assert.match(svg, /晴 · 夜间/u);
  assert.match(svg, /font-weight="700" fill="#111817">8°<\/text>/u);
  const height = Number(/<svg[^>]*height="(\d+)"/u.exec(svg)?.[1] ?? 0);
  assert.ok(height > 728, `带预警的卡片应加高（实际 ${height}）`);
});

test('天气卡片标题不带省名，副标题带省市并支持多天和全部预警', () => {
  const svg = buildQqBotCardSvg({
    type: 'weather',
    place: '铁西',
    region: '辽宁沈阳',
    date: '2026-11-24',
    current: { temp: '10', condition: '晴' },
    days: Array.from({ length: 5 }, (_, index) => ({
      label: index < 2 ? ['今天', '明天'][index] : `11-${26 + index}`,
      low: '5',
      high: '15',
      condition: '晴',
    })),
    alerts: Array.from({ length: 3 }, (_, index) => ({
      title: `辽宁省沈阳市铁西区气象台发布第 ${index + 1} 条预警信号`,
      level: '蓝色',
      issuedAt: '11-24 10:00',
    })),
  });
  assert.match(svg, />铁西天气<\/text>/u);
  assert.match(svg, /天气 · 辽宁沈阳 · 2026\.11\.24/u);
  assert.equal((svg.match(/data-alert-icon=/gu) ?? []).length, 3);
  const height = Number(/<svg[^>]*height="(\d+)"/u.exec(svg)?.[1] ?? 0);
  assert.ok(height > 900, `5 天预报加 3 条预警应继续加高（实际 ${height}）`);
});

test('天气卡片未来天气按横向列排布，并画出高低温折线', () => {
  const svg = buildQqBotCardSvg({
    type: 'weather',
    place: '沈阳',
    date: '2026-12-03',
    current: { temp: '-8', condition: '多云' },
    days: [
      { label: '今天', low: '-8', high: '0', condition: '多云' },
      { label: '明天', low: '-8', high: '9', condition: '多云' },
      { label: '12-05', low: '-8', high: '-1', condition: '阵雪' },
      { label: '12-06', low: '-8', high: '-1', condition: '多云' },
      { label: '12-07', low: '-9', high: '2', condition: '晴' },
    ],
    footer: '数据来自公开天气服务',
  });
  // 日期标签同一基线，横向排列。
  const labelYs = ['今天', '明天', '12-05', '12-06', '12-07'].map((label) => {
    const match = new RegExp(`<text x="[\\d.]+" y="(\\d+)"[^>]*>${label}</text>`, 'u').exec(svg);
    assert.ok(match, `${label} 应出现在横向预报里`);
    return Number(match[1]);
  });
  assert.equal(new Set(labelYs).size, 1, '多日预报应排在同一行');
  // 高低温两条曲线共用按温度取色的竖向渐变。
  assert.match(svg, /<linearGradient id="temperature-scale" gradientUnits="userSpaceOnUse"/u);
  assert.equal((svg.match(/stroke="url\(#temperature-scale\)"/gu) ?? []).length, 2);
  const dotFills = [
    ...svg.matchAll(
      /<circle cx="[\d.]+" cy="[\d.]+" r="3\.6" fill="(#[0-9a-f]{6})" stroke="#FFFFFF"/gu,
    ),
  ].map((match) => match[1]);
  assert.equal(dotFills.length, 10);
  assert.ok(new Set(dotFills).size >= 3, `圆点应按温度取不同颜色（实际 ${dotFills.join(',')}）`);
  // 首日（今天）列有浅色高亮。
  assert.match(
    svg,
    /<rect x="44\.0" y="468" width="120\.0" height="248" rx="20" fill="#[0-9a-f]{6}" fill-opacity="0.06"\/>/u,
  );
  // 折线数据点上下直接标温度，不再用「低温° ~ 高温°」的长文本。
  assert.match(svg, />0°</u);
  assert.match(svg, />9°</u);
  assert.match(svg, />-8°</u);
  assert.doesNotMatch(svg, /~ /u);
});

test('天气卡片把昨天排进横向预报并弱化显示', () => {
  const svg = buildQqBotCardSvg({
    type: 'weather',
    place: '沈阳',
    date: '2026-12-03',
    current: { temp: '-8', condition: '多云' },
    yesterday: { label: '昨天', low: '-4', high: '8', condition: '雨夹雪' },
    days: [
      { label: '今天', low: '-8', high: '0', condition: '多云' },
      { label: '明天', low: '-8', high: '9', condition: '多云' },
      { label: '12-05', low: '-8', high: '-1', condition: '阵雪' },
      { label: '12-06', low: '-8', high: '-1', condition: '多云' },
    ],
  });
  // 昨天 + 今天起 4 天 = 5 列，日期标签同一基线。
  const labelYs = ['昨天', '今天', '明天', '12-05', '12-06'].map((label) => {
    const match = new RegExp(`<text x="[\\d.]+" y="(\\d+)"[^>]*>${label}</text>`, 'u').exec(svg);
    assert.ok(match, `${label} 应出现在横向预报里`);
    return Number(match[1]);
  });
  assert.equal(new Set(labelYs).size, 1, '昨天和未来几天应排在同一行');
  // 昨天整列用弱化色：标签、图标和高低温数字都不抢今天的位置。
  assert.match(
    svg,
    /<text x="104\.0" y="488" text-anchor="middle" font-size="14" font-weight="700" fill="#7A8684">昨天<\/text>/u,
  );
  assert.match(svg, /fill="#7A8684">8°<\/text>/u);
  assert.match(svg, /fill="#7A8684">-4°<\/text>/u);
  // 高亮落在第二列「今天」，仍然只有 120 宽。
  assert.match(
    svg,
    /<rect x="172\.0" y="468" width="120\.0" height="248" rx="20" fill="#[0-9a-f]{6}" fill-opacity="0.06"\/>/u,
  );
});

test('天气卡片只有一天预报时用单行横条，不画折线', () => {
  const svg = buildQqBotCardSvg({
    type: 'weather',
    place: '上海',
    date: '2026-12-03',
    current: { temp: '8', condition: '晴' },
    days: [{ label: '今天', low: '3', high: '12', condition: '晴' }],
  });
  assert.match(svg, />3° ~ 12°</u);
  assert.doesNotMatch(svg, /temperature-scale/u);
});

test('车组卡标题图标与车次卡共用涂装色块', () => {
  const normalized = normalizeCard({
    type: 'action',
    icon: 'restart_alt',
    title: 'CR400BF-A-5057 运用',
    eyebrow: '车组运用 · 2026-12-03',
    color: '#ac710a',
    iconTile: {
      tile: '#f4f4f4',
      band: '#ac710a',
      glyph: '#000000',
      icon: 'directions_railway_2',
    },
    rows: [{ label: '12-02', value: 'G1' }],
  });
  assert.ok(normalized);
  assert.deepEqual(normalized.iconTile, {
    tile: '#f4f4f4',
    band: '#ac710a',
    glyph: '#000000',
    icon: 'directions_railway_2',
  });
  const svg = buildQqBotCardSvg(normalized);
  // 白底 + 8px 金色裙边 + 黑色车头，圆角半径 16。
  assert.match(svg, /<rect x="40" y="40" width="88" height="88" rx="16" fill="#f4f4f4"\/>/u);
  assert.match(
    svg,
    /<rect x="40" y="120" width="88" height="8" fill="#ac710a" clip-path="url\(#livery-tile-clip\)"\/>/u,
  );
  assert.match(svg, /<path d="[^"]+" fill="#000000"\/>/u);
});

test('智能动车组金色车头用浅金到深金的竖向光泽', () => {
  const svg = buildQqBotCardSvg({
    type: 'train',
    title: 'G1 北京南 → 上海虹桥',
    color: '#d21f2e',
    tile: '#d6d9dc',
    band: '#d21f2e',
    glyph: '#d4af37',
    icon: 'directions_railway_2',
    meta: [],
    rows: [],
  });
  assert.match(svg, /<linearGradient id="livery-gold" x1="0" y1="0" x2="0" y2="1">/u);
  assert.match(svg, /stop-color="#F0D77E"/u);
  assert.match(svg, /stop-color="#D4AF37"/u);
  assert.match(svg, /stop-color="#B3861C"/u);
  assert.match(svg, /fill="url\(#livery-gold\)"/u);
});

test('预警列表带有左右和上下内边距', () => {
  const svg = buildQqBotCardSvg({
    type: 'weather',
    place: '上海',
    date: '2026-11-24',
    current: { temp: '15', condition: '晴' },
    days: [],
    alerts: [{ title: '上海市气象台发布大风蓝色预警信号', level: '蓝色' }],
  });
  assert.match(svg, /<g transform="translate\(48,440\)" data-alert-icon="air">/u);
});

test('天气主题色按现象和昼夜取天空色，再随气温做色温偏移', () => {
  const headerColor = (input) => {
    const svg = buildQqBotCardSvg({
      type: 'weather',
      place: '上海',
      date: '2026-11-24',
      current: { temp: input.temp, condition: input.condition ?? '晴' },
      days: [],
      sun: input.sun,
    });
    return /<rect x="40" y="40" width="88" height="88" rx="14" fill="(#[0-9a-f]{6})"/u.exec(
      svg,
    )?.[1];
  };
  const day = headerColor({ temp: '15', sun: { phase: 'day' } });
  const dawn = headerColor({ temp: '15', sun: { phase: 'dawn' } });
  const dusk = headerColor({ temp: '15', sun: { phase: 'dusk' } });
  const night = headerColor({ temp: '15', sun: { phase: 'night' } });
  const hot = headerColor({ temp: '35', sun: { phase: 'day' } });
  const cold = headerColor({ temp: '-8', sun: { phase: 'day' } });
  const rain = headerColor({ temp: '15', condition: '小雨', sun: { phase: 'day' } });
  const thunder = headerColor({ temp: '15', condition: '雷阵雨', sun: { phase: 'day' } });
  for (const [label, color] of Object.entries({
    day,
    dawn,
    dusk,
    night,
    hot,
    cold,
    rain,
    thunder,
  })) {
    assert.match(color ?? '', /^#[0-9a-f]{6}$/u, `${label} 主题色应为合法色值`);
  }
  assert.notEqual(day, night, '夜间主题色应与白天不同');
  assert.notEqual(dawn, day, '清晨主题色应与白天不同');
  assert.notEqual(dusk, day, '傍晚主题色应与白天不同');
  assert.notEqual(dawn, dusk, '清晨与傍晚主题色应不同');
  assert.notEqual(hot, cold, '高温与低温主题色应不同');
  assert.notEqual(rain, day, '雨与晴的主题色应不同');
  assert.notEqual(thunder, rain, '雷与雨的主题色应不同');
});

test('所有天空色在任意气温下图标都保持白色且对比度达标', () => {
  const whiteContrast = (hex) => {
    const channel = (index) => {
      const value = Number.parseInt(hex.slice(index, index + 2), 16) / 255;
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    };
    const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
    return 1.05 / (luminance + 0.05);
  };
  const conditions = ['晴', '多云', '阴', '小雨', '小雪', '霾', '雷阵雨', '未知'];
  const phases = ['dawn', 'day', 'dusk', 'night'];
  const temperatures = ['-20', '-10', '0', '17', '25', '32', '38'];
  let checked = 0;
  for (const condition of conditions) {
    for (const phase of phases) {
      for (const temp of temperatures) {
        const svg = buildQqBotCardSvg({
          type: 'weather',
          place: '上海',
          date: '2026-11-24',
          current: { temp, condition },
          days: [],
          sun: { sunrise: '06:32', sunset: '16:58', phase },
        });
        const header = svg.slice(svg.indexOf('<g font-family'), svg.indexOf('现在'));
        const tile = /<rect x="40" y="40"[^>]*fill="(#[0-9a-f]{6})"/u.exec(header)?.[1];
        const icon = /<path d="[^"]+" fill="(#[0-9a-fA-F]{6})"\/>/u.exec(header)?.[1];
        assert.equal(
          icon?.toUpperCase(),
          '#FFFFFF',
          `${condition} ${phase} ${temp}° 图标应保持白色`,
        );
        assert.ok(
          whiteContrast(tile ?? '#000000') >= 3,
          `${condition} ${phase} ${temp}° 主题色 ${tile} 白图标对比度不足`,
        );
        checked += 1;
      }
    }
  }
  assert.equal(checked, 224);
});

test('连续取色过程中图标也保持白色且对比度达标', () => {
  const whiteContrast = (hex) => {
    const channel = (index) => {
      const value = Number.parseInt(hex.slice(index, index + 2), 16) / 255;
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    };
    const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
    return 1.05 / (luminance + 0.05);
  };
  const conditions = ['晴', '多云', '阴', '小雨', '小雪', '霾', '雷阵雨', '未知'];
  let checked = 0;
  for (const condition of conditions) {
    for (let minutes = 300; minutes <= 1180; minutes += 20) {
      const svg = buildQqBotCardSvg({
        type: 'weather',
        place: '上海',
        date: '2026-11-24',
        current: { temp: '17', condition },
        days: [],
        sun: { sunrise: '06:30', sunset: '16:30', phase: 'day', minutes },
      });
      const header = svg.slice(svg.indexOf('<g font-family'), svg.indexOf('现在'));
      const tile = /<rect x="40" y="40"[^>]*fill="(#[0-9a-f]{6})"/u.exec(header)?.[1];
      const icon = /<path d="[^"]+" fill="(#[0-9a-fA-F]{6})"\/>/u.exec(header)?.[1];
      assert.equal(icon?.toUpperCase(), '#FFFFFF', `${condition} ${minutes}分 图标应保持白色`);
      assert.ok(
        whiteContrast(tile ?? '#000000') >= 3,
        `${condition} ${minutes}分 主题色 ${tile} 白图标对比度不足`,
      );
      checked += 1;
    }
  }
  assert.equal(checked, 8 * 45);
});

test('夜间把带太阳的天气图标换成月亮', () => {
  const build = (condition, phase) =>
    buildQqBotCardSvg({
      type: 'weather',
      place: '上海',
      date: '2026-11-24',
      current: { temp: '8', condition },
      days: [],
      sun: { sunrise: '06:32', sunset: '16:58', phase },
    });
  // Material Symbols 路径前缀，用来确认选中了月亮图标。
  const clearNight = 'M484-80q-84 0-157.5-32t-128-86.5';
  const partlyCloudyNight = 'M504-465Zm20 385H420';
  const sunny = 'M440-760v-160h80v160h-80Zm266 110-56-56';
  const partlyCloudyDay = 'M440-760v-160h80v160h-80Zm266 110-55-55';
  const clearNightSvg = build('晴', 'night');
  assert.ok(clearNightSvg.includes(clearNight), '晴的夜间大图标应换成月亮');
  assert.ok(clearNightSvg.includes(partlyCloudyNight), '夜间卡片角落图标应换成月+云');
  assert.ok(!clearNightSvg.includes(sunny), '晴的夜间图标不应再出现太阳');
  const cloudyNightSvg = build('多云', 'night');
  assert.ok(cloudyNightSvg.includes(partlyCloudyNight), '多云的夜间图标应换成月+云');
  assert.ok(!cloudyNightSvg.includes(partlyCloudyDay), '多云的夜间图标不应再出现太阳');
  const clearDaySvg = build('晴', 'day');
  assert.ok(clearDaySvg.includes(sunny), '白天晴仍用太阳图标');
});

test('天空色按当前时刻在矩阵锚点之间连续插值，且走色相过渡', () => {
  const headerColor = (minutes, phase = 'day') => {
    const svg = buildQqBotCardSvg({
      type: 'weather',
      place: '上海',
      date: '2026-11-24',
      current: { temp: '17', condition: '晴' },
      days: [],
      sun: { sunrise: '06:30', sunset: '16:30', phase, minutes },
    });
    return /<rect x="40" y="40" width="88" height="88" rx="14" fill="(#[0-9a-f]{6})"/u.exec(
      svg,
    )?.[1];
  };
  const rgb = (hex) => [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16));
  const hue = (hex) => {
    const [r, g, b] = rgb(hex).map((value) => value / 255);
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const delta = max - min;
    if (delta === 0) {
      return 0;
    }
    const raw =
      max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
    return (raw * 60 + 360) % 360;
  };
  const close = (actual, expected, tolerance = 3) =>
    rgb(actual).every((value, index) => Math.abs(value - rgb(expected)[index]) <= tolerance);
  const whiteContrast = (hex) => {
    const channel = (index) => {
      const value = Number.parseInt(hex.slice(index, index + 2), 16) / 255;
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    };
    const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
    return 1.05 / (luminance + 0.05);
  };
  const dawn = headerColor(420, 'dawn'); // 日出后 30 分钟，正好是清晨锚点
  const day = headerColor(510); // 日出后 2 小时，正好是白天锚点
  const noon = headerColor(690); // 11:30，日出日落中点，正午锚点
  const dusk = headerColor(1020, 'dusk'); // 日落后 30 分钟，正好是傍晚锚点
  assert.ok(close(dawn, '#D7758D'), `清晨锚点应接近矩阵清晨色（实际 ${dawn}）`);
  assert.ok(close(day, '#3B86C9'), `白天锚点应接近矩阵白天色（实际 ${day}）`);
  assert.ok(close(noon, '#6098CA'), `正午锚点应是保留饱和度的提亮色（实际 ${noon}）`);
  assert.ok(close(dusk, '#C9761B'), `傍晚锚点应接近矩阵傍晚色（实际 ${dusk}）`);
  assert.ok(
    whiteContrast(noon) < whiteContrast(day) - 0.4,
    `正午应比白天更亮（对比度 ${whiteContrast(noon).toFixed(2)} vs ${whiteContrast(day).toFixed(2)}）`,
  );
  // 上午/下午远离正午时回到更饱和的白天色
  const morning = headerColor(540);
  const afternoon = headerColor(840);
  assert.ok(!close(morning, noon, 6) && !close(afternoon, noon, 6), '远离正午时应回到白天色');
  assert.ok(
    whiteContrast(morning) > whiteContrast(noon) + 0.2 &&
      whiteContrast(afternoon) > whiteContrast(noon) + 0.2,
    '上午/下午应比正午更饱和、更暗',
  );
  const dawnToDay = headerColor(465, 'dawn'); // 清晨与白天锚点之间
  assert.ok(!close(dawnToDay, '#D7758D') && !close(dawnToDay, '#3B86C9'), '中间时刻应是插值色');
  assert.ok(
    hue(dawnToDay) > 240 && hue(dawnToDay) < 330,
    `清晨到白天应走紫红色相过渡（实际色相 ${hue(dawnToDay).toFixed(0)}）`,
  );
  const dayToDusk = headerColor(975, 'dusk'); // 白天与傍晚锚点之间
  assert.ok(
    hue(dayToDusk) > 250 && hue(dayToDusk) < 350,
    `白天到傍晚应走紫红色相、不经过黄绿（实际色相 ${hue(dayToDusk).toFixed(0)}）`,
  );
});

test('傍晚到夜间的色相过渡不经过黄绿', () => {
  const conditions = ['晴', '多云', '阴', '小雨', '小雪', '霾', '雷阵雨', '未知'];
  const hueOf = (hex) => {
    const rgb = [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16) / 255);
    const [r, g, b] = rgb;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const delta = max - min;
    if (delta === 0) {
      return 0;
    }
    const raw =
      max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
    return (raw * 60 + 360) % 360;
  };
  const headerColor = (condition, minutes) => {
    const svg = buildQqBotCardSvg({
      type: 'weather',
      place: '上海',
      date: '2026-11-24',
      current: { temp: '17', condition },
      days: [],
      sun: { sunrise: '06:30', sunset: '16:30', phase: 'night', minutes },
    });
    return /<rect x="40" y="40" width="88" height="88" rx="14" fill="(#[0-9a-f]{6})"/u.exec(
      svg,
    )?.[1];
  };
  // 傍晚锚点（日落后 30 分钟）到夜间锚点（日落后 2 小时）之间采样，
  // 只能走橙 → 红 → 紫 → 蓝，不能经过黄绿（色相约 70°–170°）。
  for (const condition of conditions) {
    for (let minutes = 1020; minutes <= 1200; minutes += 15) {
      const color = headerColor(condition, minutes);
      const hue = hueOf(color);
      assert.ok(
        hue < 70 || hue > 170,
        `${condition} ${minutes}分 的色相 ${hue.toFixed(0)}° 落进了黄绿区间（${color}）`,
      );
    }
  }
});

test('天气卡片经过接口归一化后仍保留预警和日出日落', () => {
  const normalized = normalizeCard({
    type: 'weather',
    place: '上海市',
    date: '2026-11-24',
    current: { temp: '8', condition: '晴' },
    days: [],
    alerts: [{ title: '上海市气象台发布大风蓝色预警信号', level: '蓝色', issuedAt: '11-24 10:00' }],
    sun: { sunrise: '06:32', sunset: '16:58', phase: 'night' },
  });
  assert.equal(normalized?.alerts?.[0]?.level, '蓝色');
  assert.equal(normalized?.sun?.phase, 'night');
  assert.equal(normalized?.sun?.sunrise, '06:32');
});

test('天气预警按种类选择图标', () => {
  const svg = buildQqBotCardSvg({
    type: 'weather',
    place: '上海市',
    date: '2026-11-24',
    current: { temp: '15', condition: '多云' },
    days: [],
    alerts: [
      { title: '上海市气象台发布大风蓝色预警信号', level: '蓝色', type: '大风' },
      { title: '上海市气象台发布暴雨黄色预警信号', level: '黄色', type: '暴雨' },
    ],
  });
  assert.match(svg, /data-alert-icon="air"/u);
  assert.match(svg, /data-alert-icon="water"/u);
  assert.doesNotMatch(svg, /stroke-opacity="0.28"/u);
  assert.doesNotMatch(svg, /<circle cx="26" cy="25"/u);
});

test('POI 卡片使用自己的图标和分类语义色', () => {
  const icon =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2ZQAAAABJRU5ErkJggg==';
  const svg = buildQqBotCardSvg({
    type: 'poi',
    label: '临东茶话会',
    category: '餐饮',
    color: '#E86A33',
    iconDataUri: icon,
    description: '测试地点',
    shareUrl: 'https://yct.example.com/map?m=poi-1',
    date: '2026-11-24',
  });
  assert.match(svg, /<rect x="40" y="40" width="88" height="88" rx="14" fill="#E86A33"\/>/u);
  assert.match(svg, /<image x="58" y="58" width="52" height="52" href="data:image\/png;base64,/u);
});

test('GB2312 涂卡按 0-9 行对齐', () => {
  const svg = buildQqBotCardSvg({
    type: 'gb2312',
    date: '2026-11-24',
    // 12 34 → 1、2、3、4 四个数字。
    entries: [{ char: '临', area: 12, position: 34 }],
  });
  const marks = [
    ...svg.matchAll(
      /<rect x="([\d.]+)" y="([\d.]+)" width="[\d.]+" height="[\d.]+" rx="1" fill="#111817"/gu,
    ),
  ].map((match) => ({ x: Number(match[1]), y: Number(match[2]) }));
  assert.equal(marks.length, 4);
  const scale = 560 / 204;
  // 底图行中心从设计坐标 45.1 开始，每行 9；第一行是数字 0，数字 1 的中心在 54.1。
  const firstCenter = marks[0].y + 1.6 * scale;
  assert.ok(Math.abs(firstCenter - (180 + 54.1 * scale)) < 2, `首位标记中心 y=${firstCenter}`);
  for (let index = 1; index < marks.length; index += 1) {
    const spacing = marks[index].y - marks[index - 1].y;
    assert.ok(Math.abs(spacing - 9 * scale) < 1, `行距应约 ${9 * scale}（实际 ${spacing}）`);
  }
});

test('长昵称不会截掉页眉日期和页脚时间', () => {
  const name = 'AAAAAA【享受美好早八×2】沈局沈段HXD3D0635';
  const svg = buildQqBotCardSvg({
    type: 'fortune',
    name,
    score: 45,
    text: '宜看纪录片',
    date: '2026-11-20',
    reset: false,
    footer: `仅供娱乐｜${name}｜11-20 07:30`,
  });
  assert.match(svg, /· 2026\.11\.20<\/text>/u);
  assert.match(svg, /· 11-20 07:30<\/text>/u);
});

test('签文卡按文案配手绘插图，未收录的签文保持纯文字', () => {
  const withSticker = buildQqBotCardSvg({
    type: 'fortune',
    name: '测试',
    score: 88,
    text: '宜出门',
    date: '2026-11-27',
    reset: false,
  });
  assert.match(
    withSticker,
    /<image x="[\d.]+" y="[\d.]+" width="168" height="168" href="data:image\/png;base64,/u,
  );

  const withoutSticker = buildQqBotCardSvg({
    type: 'fortune',
    name: '测试',
    score: 88,
    // 故意的非签文文本，保证不会命中插图映射。
    text: '未收录的测试签文',
    date: '2026-11-27',
    reset: false,
  });
  assert.doesNotMatch(withoutSticker, /data:image\/png;base64,/u);
});

test('签文插图忽略标点差异匹配', () => {
  const svg = buildQqBotCardSvg({
    type: 'fortune',
    name: '测试',
    score: 88,
    // 文案列表写作「宜拍下偶遇的喵~」，去掉波浪号也要能配上图。
    text: '宜拍下偶遇的喵',
    date: '2026-11-27',
    reset: false,
  });
  assert.match(svg, /data:image\/png;base64,/u);
});

test('机器人在本地渲染卡片 PNG', async () => {
  const png = await renderCardPng({
    type: 'dice',
    count: 2,
    sides: 6,
    bonus: 1,
    rolls: [4, 5],
    total: 10,
    date: '2026-11-18',
    footer: '测试',
  });
  assert.ok(Buffer.isBuffer(png));
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
});

test('批量卡片按序绘制各段，转义多行文字，隔离渐变并共用页脚', async () => {
  const result = (title, value, color) => ({
    label: '计算',
    reply: `= ${value}`,
    card: { type: 'result', icon: 'calculate', title, result: value, color, eyebrow: '算式' },
  });
  const batch = {
    type: 'batch',
    items: [
      result('第一次计算', '123', '#168F78'),
      { label: '纯文字', reply: '中间 <文本> & 提示\n' + '长'.repeat(80) + '尾字' },
      result('第二次计算', '456', '#2584E8'),
    ],
    footer: '测试来源｜小明｜12-29 08:00',
  };
  const svg = buildQqBotCardSvg(batch);
  assert.match(svg, />123<[\s\S]*中间 &lt;文本&gt; &amp; 提示<[\s\S]*尾字<[\s\S]*>456</u);
  assert.doesNotMatch(svg, /长{40}/u);
  assert.equal(svg.match(/>测试来源</gu).length, 1);
  assert.match(svg, /小明 · 12-29 08:00/u);
  const ids = Array.from(svg.matchAll(/ id="([^"]+)"/gu), (match) => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  for (const [, id] of svg.matchAll(/url\(#([^)]+)\)/gu)) assert.ok(ids.includes(id));
  const png = await renderCardPng(batch);
  assert.equal(png.readUInt32BE(16), 720);
  assert.equal(png.readUInt32BE(20), Number(svg.match(/^<svg [^>]*height="(\d+)"/u)[1]));
  assert.ok(png.readUInt32BE(20) > 2 * 500);
});

test('批量内单项模板出错时就地展示文字，超长候选后仍保留下一张卡', () => {
  const svg = buildQqBotCardSvg({
    type: 'batch',
    items: [
      { label: '骰子', reply: '本次掷出 2 点', card: { type: 'dice' } },
      { label: '地铁查询', reply: '候选站\n'.repeat(500) },
      { label: '骰子', card: { type: 'dice', count: 1, sides: 6, bonus: 0, rolls: [5], total: 5 } },
    ],
  });
  assert.match(svg, /本次掷出 2 点[\s\S]*候选站[\s\S]*请查看文字回复[\s\S]*掷骰子[\s\S]*>5</u);
});

test('本地 POI 卡片会生成二维码，不依赖网页卡片路由', async () => {
  const png = await renderCardPng({
    type: 'poi',
    label: '测试地点',
    category: '餐饮',
    description: '测试描述',
    shareUrl: 'https://yct.example.com/map?m=test',
    date: '2026-11-18',
  });
  assert.ok(png.length > 10_000);
});

test('同城车站卡：站名与电报码 chip 自动排版', () => {
  const svg = buildQqBotCardSvg({
    type: 'station-list',
    city: '北京',
    title: '北京 同城车站',
    eyebrow: '同城车站 · 2026-12-02',
    count: 2,
    stations: [
      { name: '北京站', code: 'BJP' },
      { name: '北京南站', code: 'VNP' },
    ],
    footer: '数据：中国铁路 12306',
  });
  assert.match(svg, /北京 同城车站/u);
  assert.match(svg, />北京南站</u);
  assert.match(svg, />VNP</u);
  assert.match(svg, /共 2 站/u);
  const height = Number(/<svg[^>]*height="(\d+)"/u.exec(svg)?.[1] ?? 0);
  assert.ok(height > 380);
});

test('上车提示卡：经停站与时刻按行渲染', () => {
  const svg = buildQqBotCardSvg({
    type: 'notice',
    icon: 'login',
    title: '已上车 G1',
    eyebrow: '铁路漫游 · 基地 北京',
    meta: ['北京南 09:00 开'],
    description: ['本车经停站与时刻如下。'],
    stops: [
      { label: '北京南', detail: '上车站', time: '09:00' },
      { label: '济南西', detail: '停 2 分', time: '10:20/10:22' },
    ],
    stopsTitle: '经停站',
    stopsNote: '另有 3 站',
  });
  assert.match(svg, /经停站/u);
  assert.match(svg, />北京南</u);
  assert.match(svg, /10:20\/10:22/u);
  assert.match(svg, /另有 3 站/u);
});

test('到发大屏：全部方向靠始发/终到列区分，不再加方向徽标', () => {
  const svg = buildQqBotCardSvg({
    type: 'station-board',
    station: '上海虹桥',
    direction: 'all',
    dateLabel: '今天',
    clock: '10:15',
    page: 1,
    totalPages: 1,
    total: 2,
    entries: [
      {
        time: '10:16',
        code: 'G1',
        startStation: '北京南',
        endStation: '上海虹桥',
        kind: 'departure',
      },
      {
        time: '10:19',
        code: 'G2',
        startStation: '南京南',
        endStation: '上海虹桥',
        kind: 'arrival',
      },
    ],
  });
  assert.match(svg, />北京南</u);
  assert.match(svg, />南京南</u);
  assert.doesNotMatch(svg, />发</u);
  assert.doesNotMatch(svg, />到</u);
});

test('车次卡 / 行程卡支持车型百科封面，缺封面时保持原样', () => {
  const imageDataUri =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const withCover = buildQqBotCardSvg({
    type: 'train',
    title: 'G1 北京南 → 上海虹桥',
    color: '#d21f2e',
    tile: '#d6d9dc',
    band: '#d21f2e',
    glyph: '#000000',
    icon: 'directions_railway_2',
    imageDataUri,
    imageCredit: '图 N509FZ（CC BY-SA 4.0）',
    imageCaption: '复兴号CR400BF型电力动车组',
    rows: [],
  });
  assert.match(withCover, /train-cover-clip/u);
  assert.match(withCover, /<image x="40" y="\d+" width="640" height="200"/u);
  assert.match(withCover, /图 N509FZ/u);
  assert.match(withCover, /车型示意图：复兴号CR400BF型电力动车组（非本趟实拍）/u);

  const withoutCover = buildQqBotCardSvg({
    type: 'train',
    title: 'G1 北京南 → 上海虹桥',
    color: '#d21f2e',
    tile: '#d6d9dc',
    band: '#d21f2e',
    glyph: '#000000',
    icon: 'directions_railway_2',
    rows: [],
  });
  assert.doesNotMatch(withoutCover, /train-cover-clip/u);
});

test('metro-station 卡片：normalizeCard 清洗字段并回退非法颜色', () => {
  const card = normalizeCard({
    type: 'metro-station',
    city: '沈阳',
    name: '青年大街',
    color: 'not-a-color',
    status: '已开通',
    lines: [
      { name: '1号线', color: '#CF3517', operator: '沈阳地铁集团有限公司运营一分公司' },
      { name: '2号线', color: 'bad-color' },
    ],
    transfer: ['3号线', '4号线'],
    operators: ['沈阳地铁集团有限公司运营一分公司'],
    exits: { count: 4, codes: ['A', 'B', 'C', 'D'] },
    dataSource: 'CGo OpenMap',
    updatedAt: '采集 2026-12-04',
    timetableAvailable: true,
    timetableSource: '沈阳地铁官网',
    timetableNote: 'x'.repeat(200),
    directions: Array.from({ length: 8 }, (_, index) => ({
      lineName: '1号线',
      destination: `方向${index}`,
      first: index === 7 ? 'bad' : '06:00',
      last: '22:00',
      lastSummer: '23:00',
      lastWinter: '22:20',
      firstWorkday: '06:00',
      firstRestday: '06:10',
    })),
  });
  assert.equal(card?.type, 'metro-station');
  assert.equal(card.city, '沈阳');
  assert.equal(card.name, '青年大街');
  assert.equal(card.color, '#168F78');
  assert.equal(card.lines.length, 2);
  assert.equal(card.lines[0]?.color, '#CF3517');
  assert.equal(card.lines[1]?.color, '#168F78');
  assert.deepEqual(card.transfer, ['3号线', '4号线']);
  assert.equal(card.exits?.count, 4);
  assert.deepEqual(card.exits?.codes, ['A', 'B', 'C', 'D']);
  // 渲染器完整保留处理器提供的方向，合并站不能在这里被二次截为 6 行。
  assert.equal(card.directions?.length, 8);
  assert.equal(card.directions?.[0]?.lastSummer, '23:00');
  assert.equal(card.directions?.[0]?.lastWinter, '22:20');
  assert.equal(card.directions?.[0]?.firstWorkday, '06:00');
  assert.equal(card.directions?.[0]?.firstRestday, '06:10');
  assert.equal(card.timetableNote?.length, 120);
});

test('metro-line 卡片：normalizeCard 清洗站序/方向并兼容旧 terminals', () => {
  const card = normalizeCard({
    type: 'metro-line',
    city: '沈阳',
    name: '1号线',
    color: 'not-a-color',
    status: '已开通',
    terminals: ['十三号街', '双马'],
    stations: Array.from({ length: 70 }, (_, index) => ({
      name: `站${index}`,
      transfer: index === 1 ? ['2号线', '3号线'] : [],
      isTransfer: index === 2,
      opened: index !== 3,
    })),
    directions: Array.from({ length: 6 }, (_, index) => ({
      destination: `终点${index}`,
      first: '06:00',
      last: '22:00',
      lastSummer: '23:00',
      lastWinter: '22:20',
    })),
    notes: ['第一条说明', '第二条说明', '第三条不应展示'],
  });
  assert.equal(card?.type, 'metro-line');
  assert.equal(card.color, '#168F78');
  assert.equal(card.firstStation, '十三号街');
  assert.equal(card.lastStation, '双马');
  assert.equal(card.stations.length, 70);
  assert.equal(card.directions?.length, 4);
  assert.equal(card.directions?.[0]?.lastSummer, '23:00');
  assert.deepEqual(card.notes, ['第一条说明', '第二条说明']);
});

test('metro-station 卡片 SVG 渲染线路 chips、档案网格与首末班标签', () => {
  const card = normalizeCard({
    type: 'metro-station',
    city: '沈阳',
    name: '青年大街',
    color: '#CF3517',
    status: '已开通',
    lines: [
      { name: '1号线', color: '#CF3517', operator: '沈阳地铁集团有限公司运营一分公司' },
      { name: '2号线', color: '#EE782D' },
    ],
    transfer: ['3号线'],
    operators: ['沈阳地铁集团有限公司运营一分公司'],
    exits: { count: 4, codes: ['A', 'B', 'C', 'D'] },
    dataSource: 'CGo OpenMap',
    updatedAt: '采集 2026-12-04',
    timetableAvailable: true,
    timetableSource: '沈阳地铁官网（采集 2026-12-04）',
    directions: [
      {
        lineName: '1号线',
        destination: '双马',
        first: '06:00',
        last: '22:30',
        lastSummer: '23:00',
        lastWinter: '22:20',
      },
      {
        lineName: '2号线',
        destination: '十三号街',
        first: '06:10',
        last: '22:20',
        firstWorkday: '06:10',
        firstRestday: '06:20',
      },
    ],
    footer: 'CGo OpenMap · AGPL-3.0 / ODbL',
  });
  const svg = buildQqBotCardSvg(card);
  assert.match(svg, /width="720"/u);
  assert.match(svg, />青年大街</u);
  assert.match(svg, /沈阳 · 地铁站 · 已开通/u);
  assert.match(svg, />2 条线路</u);
  assert.match(svg, />可换乘 1 条</u);
  assert.match(svg, />所属线路</u);
  assert.match(svg, />1号线</u);
  assert.match(svg, />2号线</u);
  assert.match(svg, />车站档案</u);
  assert.match(svg, />出入口</u);
  // 出入口改为列表：A/B/C/D 各占一行，不再压成「4 个 · A/B/C/D」。
  assert.match(svg, />A</u);
  assert.match(svg, />B</u);
  assert.match(svg, />C</u);
  assert.match(svg, />D</u);
  assert.match(svg, />OpenMap 数据</u);
  assert.match(svg, />首末班</u);
  assert.match(svg, /末班 夏季23:00 \/ 冬季22:20/u);
  assert.match(svg, /首班 工作日06:10 \/ 休息日06:20/u);
  assert.match(svg, /首末班来源：沈阳地铁官网/u);
  assert.match(svg, /CGo OpenMap · AGPL-3.0 \/ ODbL/u);
  assert.doesNotMatch(svg, /href="https?:/u);
  const height = Number(/<svg[^>]*height="(\d+)"/u.exec(svg)?.[1] ?? 0);
  assert.ok(height > 500, `车站卡应随内容自适应高度（实际 ${height}）`);
});

test('metro-line 卡片 SVG 完整分栏渲染长站序及换乘/未开通标记', () => {
  const stations = Array.from({ length: 40 }, (_, index) => ({
    name: `站${index + 1}`,
    isTransfer: index === 5 || index === 20,
    opened: index !== 7,
  }));
  const card = normalizeCard({
    type: 'metro-line',
    city: '沈阳',
    name: '1号线',
    color: '#CF3517',
    status: '部分区段未开通',
    firstStation: '站1',
    lastStation: '站40',
    stationCount: 40,
    operator: '沈阳地铁集团有限公司运营一分公司',
    stations,
    timetableAvailable: true,
    timetableSource: '沈阳地铁官网',
    directions: [
      { lineName: '1号线', direction: 'up', destination: '站40', first: '06:00', last: '22:30' },
      { lineName: '1号线', direction: 'down', destination: '站1', first: '06:10', last: '22:20' },
    ],
    notes: ['直通/共线：贯通运行 · 1号线、八通线'],
    footer: 'CGo OpenMap · AGPL-3.0 / ODbL',
  });
  const svg = buildQqBotCardSvg(card);
  assert.match(svg, /width="720"/u);
  assert.match(svg, />1号线</u);
  assert.match(svg, /沈阳 · 地铁线路/u);
  assert.match(svg, />40 站</u);
  assert.match(svg, />站序</u);
  assert.match(svg, />站1</u);
  assert.match(svg, />站40</u);
  assert.doesNotMatch(svg, /中间.*站略|首末班|06:00|22:30/u);
  for (const station of stations) assert.ok(svg.includes(`>${station.name}</text>`));
  // 换乘站：白色圆点灰色描边（不再写「换乘站」文字）。
  assert.match(svg, /stroke="#6F7775"/u);
  assert.match(svg, /未开通/u);
  assert.match(svg, /始发/u);
  assert.match(svg, /终到/u);
  assert.match(svg, /直通\/共线：贯通运行/u);
  assert.match(svg, /CGo OpenMap · AGPL-3.0 \/ ODbL/u);
  assert.doesNotMatch(svg, /href="https?:/u);
  const height = Number(/<svg[^>]*height="(\d+)"/u.exec(svg)?.[1] ?? 0);
  assert.ok(height > 600 && height < 1000, `40 站线路卡应以双栏完整展示（实际 ${height}）`);
});

test('metro-station / metro-line 卡片可以渲染 PNG', async () => {
  const stationCard = normalizeCard({
    type: 'metro-station',
    city: '大连',
    name: '九里',
    color: '#FDD000',
    status: '已开通',
    lines: [
      { name: '3号线支线', color: '#E4007F' },
      { name: '13号线', color: '#FDD000' },
    ],
    transfer: [],
    operators: ['大连交通集团大连地铁公司三号线分公司'],
    exits: { count: 2, codes: ['A', 'B'] },
    dataSource: 'CGo OpenMap',
    updatedAt: '采集 2026-12-04',
    timetableAvailable: true,
    timetableSource: '大连公共交通建设投资集团「站点查询」公开接口（采集 2026-09-28）',
    directions: [
      { lineName: '3号线支线', destination: '开发区', first: '05:55', last: '20:15' },
      { lineName: '13号线', destination: '普兰店振兴街', first: '06:46', last: '20:11' },
    ],
  });
  const lineCard = normalizeCard({
    type: 'metro-line',
    city: '大连',
    name: '13号线',
    color: '#FDD000',
    status: '已开通',
    firstStation: '九里',
    lastStation: '普兰店振兴街',
    stationCount: 12,
    operator: '大连交通集团大连地铁公司十三号线分公司',
    stations: Array.from({ length: 12 }, (_, index) => ({ name: `站${index + 1}` })),
    notes: ['直通/共线：贯通运行 · 大连地铁13号线、大连地铁3号线支线'],
  });
  for (const card of [stationCard, lineCard]) {
    assert.ok(card);
    const png = await renderCardPng(card);
    assert.ok(png.length > 10_000);
    assert.equal(png.subarray(0, 4).toString('hex'), '89504e47');
  }
});

test('地铁卡片无首末班数据时隐藏标题与占位说明', () => {
  const station = normalizeCard({
    type: 'metro-station',
    city: '沈阳',
    name: '青年大街',
    color: '#CF3517',
    lines: [{ name: '1号线', color: '#CF3517' }],
    timetableAvailable: false,
    timetableNote: '沈阳地铁暂未收录逐站首末班数据。',
  });
  const stationSvg = buildQqBotCardSvg(station);
  assert.doesNotMatch(stationSvg, /沈阳地铁暂未收录逐站首末班数据|首末班/u);

  const line = normalizeCard({
    type: 'metro-line',
    city: '上海',
    name: '11号线',
    color: '#871C2B',
    stations: [{ name: '花桥' }, { name: '迪士尼' }],
    timetableAvailable: false,
    timetableNote: '该城市暂未收录首末班数据。',
  });
  const lineSvg = buildQqBotCardSvg(line);
  assert.doesNotMatch(lineSvg, /首末班|该城市暂未收录首末班数据/u);
});

const TINY_PNG_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('metro-station 卡片：有百科图时渲染 image 标签和图片署名', () => {
  const card = normalizeCard({
    type: 'metro-station',
    city: '大连',
    name: '九里',
    color: '#FDD000',
    status: '已开通',
    lines: [{ name: '13号线', color: '#FDD000' }],
    exits: { count: 2, codes: ['A', 'B'] },
    dataSource: 'CGo OpenMap',
    timetableAvailable: false,
    timetableNote: '该城市暂未收录首末班数据。',
    imageDataUri: TINY_PNG_URI,
    imageCredit: '图 测试作者（CC BY-SA 4.0）',
    imageCaption: '沿线车站：九里站',
    imageSourceUrl: 'https://www.qiuwenbaike.cn/wiki/Test',
  });
  const svg = buildQqBotCardSvg(card);
  assert.match(
    svg,
    /<image x="40" y="150" width="640" height="200" href="data:image\/png;base64,/u,
  );
  assert.match(svg, /沿线车站：九里站/u);
  assert.match(svg, /测试作者/u);
  assert.doesNotMatch(svg, /href="https?:/u);
});

test('metro-line 卡片：有百科图 + 贯通覆盖时渲染双色时间轴与图例', () => {
  const card = normalizeCard({
    type: 'metro-line',
    city: '大连',
    name: '13号线',
    color: '#FDD000',
    status: '已开通',
    firstStation: '九里',
    lastStation: '普兰店振兴街',
    stationCount: 4,
    stations: [
      { name: '九里' },
      { name: '十三里' },
      { name: '二十里堡' },
      { name: '普兰店振兴街' },
    ],
    timetableAvailable: false,
    timetableNote: '该城市暂未收录首末班数据。',
    coverage: [
      {
        lineName: '3号线支线',
        color: '#E4007F',
        stations: ['九里', '十三里'],
        extensionStations: ['十九局', '和平路', '东山路', '鸿玮澜山', '通世泰', '开发区'],
        junction: '十三里',
        terminal: '开发区',
        note: '九里—十三里（13号线↔3号线支线）；3号线支线 延伸 十三里—开发区',
      },
    ],
    imageDataUri: TINY_PNG_URI,
    imageCredit: '图 Chihyuen（CC BY-SA 4.0）',
    imageCaption: '沿线车站：石河黄旗站',
  });
  const svg = buildQqBotCardSvg(card);
  assert.match(
    svg,
    /<image x="40" y="150" width="640" height="200" href="data:image\/png;base64,/u,
  );
  // 主竖线用本线色，覆盖线用相关线路色。
  assert.match(svg, /stroke="#FDD000"/u);
  assert.match(svg, /stroke="#E4007F"/u);
  // 贯通区段：左列「贯通·3支」只标一次 + 相关线路颜色的延伸段（图例已去掉）。
  assert.match(svg, /贯通·3支/u);
  assert.match(svg, /十九局/u);
  assert.match(svg, /开发区/u);
  assert.doesNotMatch(svg, /3号线支线（十三里—开发区）/u);
  assert.match(svg, /沿线车站：石河黄旗站/u);
  assert.doesNotMatch(svg, /href="https?:/u);
});

test('贯通段头尾均连接本线且先画线后画白色站点', () => {
  for (const side of ['head', 'tail']) {
    const svg = buildQqBotCardSvg(
      normalizeCard({
        type: 'metro-line',
        city: '测试',
        name: '本线',
        color: '#FDD000',
        stations: [{ name: '首站' }, { name: '末站' }],
        coverage: [
          {
            lineName: '支线',
            color: '#E4007F',
            side,
            stations: [side === 'head' ? '首站' : '末站'],
            extensionStations: ['延伸一', '延伸二'],
          },
        ],
      }),
    );
    const extension =
      /<line x1="([\d.]+)" y1="([\d.]+)" x2="[\d.]+" y2="([\d.]+)" stroke="#E4007F"/u.exec(svg);
    const main = /<line x1="[\d.]+" y1="([\d.]+)" x2="[\d.]+" y2="([\d.]+)" stroke="#FDD000"/u.exec(
      svg,
    );
    assert.ok(extension && main);
    assert.equal(
      side === 'head' ? extension[3] : extension[2],
      side === 'head' ? main[1] : main[2],
    );
    const nodes = [
      ...svg.matchAll(
        /<circle cx="[\d.]+" cy="[\d.]+" r="[\d.]+" fill="#FFFFFF" stroke="#E4007F"/gu,
      ),
    ];
    assert.equal(nodes.length, 2);
    assert.ok(
      nodes.every((node) => node.index > extension.index),
      '延伸圆点必须覆盖色线',
    );
  }
});

test('metro-line coverage 清洗：最多 3 条、站名/线路名截断、非法色回退', () => {
  const card = normalizeCard({
    type: 'metro-line',
    city: '大连',
    name: '13号线',
    color: '#FDD000',
    stations: [{ name: '九里' }],
    coverage: Array.from({ length: 5 }, (_, index) => ({
      lineName: index === 0 ? '线'.repeat(40) : `相关线路${index}`,
      color: 'bad-color',
      stations: Array.from({ length: 70 }, (_, stationIndex) => `站${stationIndex}`),
      extensionStations: Array.from({ length: 70 }, (_, stationIndex) => `延伸站${stationIndex}`),
      junction: '接'.repeat(40),
      terminal: '终'.repeat(40),
      note: 'x'.repeat(200),
    })),
  });
  assert.equal(card?.coverage?.length, 3);
  assert.equal(card.coverage[0]?.lineName.length, 24);
  assert.equal(card.coverage[0]?.color, '#168F78');
  assert.equal(card.coverage[0]?.stations.length, 70);
  assert.equal(card.coverage[0]?.extensionStations?.length, 70);
  assert.equal(card.coverage[0]?.junction?.length, 24);
  assert.equal(card.coverage[0]?.terminal?.length, 24);
  assert.equal(card.coverage[0]?.note.length, 60);
  const svg = buildQqBotCardSvg(card);
  assert.match(svg, /fill="#168F78"/u);
});

test('无图无覆盖的地铁卡片不渲染 image 与覆盖线，PNG 正常', async () => {
  const station = normalizeCard({
    type: 'metro-station',
    city: '沈阳',
    name: '青年大街',
    lines: [{ name: '1号线', color: '#CF3517' }],
  });
  const line = normalizeCard({
    type: 'metro-line',
    city: '沈阳',
    name: '1号线',
    stations: [{ name: '十三号街' }, { name: '黎明广场' }],
  });
  for (const card of [station, line]) {
    const svg = buildQqBotCardSvg(card);
    assert.doesNotMatch(svg, /<image x="40" y="150" width="640" height="200"/u);
  }
  const png = await renderCardPng(line);
  assert.ok(png.length > 10_000);
  assert.equal(png.subarray(0, 4).toString('hex'), '89504e47');
});
