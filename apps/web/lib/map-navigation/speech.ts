/**
 * 英语语音播报前的文本规范化：把常见道路/地点缩略词展开成完整词，
 * 避免 TTS 把 “Rd.”、“St.”、“N” 等读成字母或读错词义。
 * 仅用于语音文本，不改动页面展示标签。
 */

const DIRECTIONS: Readonly<Record<string, string>> = {
  N: 'North',
  S: 'South',
  E: 'East',
  W: 'West',
  NE: 'Northeast',
  NW: 'Northwest',
  SE: 'Southeast',
  SW: 'Southwest',
};

const WORD_ABBREVIATIONS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bApt\.?(?=\s|$|[,;:)])/gi, 'Apartment'],
  [/\bAssoc\.?(?=\s|$|[,;:)])/gi, 'Association'],
  [/\bAve\.?(?=\s|$|[,;:)])/gi, 'Avenue'],
  [/\bBlvd\.?(?=\s|$|[,;:)])/gi, 'Boulevard'],
  [/\bBldg\.?(?=\s|$|[,;:)])/gi, 'Building'],
  [/\bByp\.?(?=\s|$|[,;:)])/gi, 'Bypass'],
  [/\bCir\.?(?=\s|$|[,;:)])/gi, 'Circle'],
  [/\bCorp\.?(?=\s|$|[,;:)])/gi, 'Corporation'],
  [/\bCtr\.?(?=\s|$|[,;:)])/gi, 'Center'],
  [/\bCt\.?(?=\s|$|[,;:)])/gi, 'Court'],
  [/\bDept\.?(?=\s|$|[,;:)])/gi, 'Department'],
  [/\bEst\.?(?=\s|$|[,;:)])/gi, 'Estates'],
  [/\bExpy\.?(?=\s|$|[,;:)])/gi, 'Expressway'],
  [/\bExpwy\.?(?=\s|$|[,;:)])/gi, 'Expressway'],
  [/\bFwy\.?(?=\s|$|[,;:)])/gi, 'Freeway'],
  [/\bGov\.?(?=\s|$|[,;:)])/gi, 'Government'],
  [/\bHts\.?(?=\s|$|[,;:)])/gi, 'Heights'],
  [/\bHwy\.?(?=\s|$|[,;:)])/gi, 'Highway'],
  [/\bInc\.?(?=\s|$|[,;:)])/gi, 'Incorporated'],
  [/\bInst\.?(?=\s|$|[,;:)])/gi, 'Institute'],
  [/\bIntl\.?(?=\s|$|[,;:)])/gi, 'International'],
  [/\bJr\.?(?=\s|$|[,;:)])/gi, 'Junior'],
  [/\bLn\.?(?=\s|$|[,;:)])/gi, 'Lane'],
  [/\bLtd\.?(?=\s|$|[,;:)])/gi, 'Limited'],
  [/\bMt\.?(?=\s|$|[,;:)])/gi, 'Mount'],
  [/\bOrg\.?(?=\s|$|[,;:)])/gi, 'Organization'],
  [/\bPk\.?(?=\s|$|[,;:)])/gi, 'Park'],
  [/\bPkwy\.?(?=\s|$|[,;:)])/gi, 'Parkway'],
  [/\bPl\.?(?=\s|$|[,;:)])/gi, 'Place'],
  [/\bPlz\.?(?=\s|$|[,;:)])/gi, 'Plaza'],
  [/\bPt\.?(?=\s|$|[,;:)])/gi, 'Point'],
  [/\bRd\.?(?=\s|$|[,;:)])/gi, 'Road'],
  [/\bRte\.?(?=\s|$|[,;:)])/gi, 'Route'],
  [/\bRt\.?(?=\s|$|[,;:)])/gi, 'Route'],
  [/\bSq\.?(?=\s|$|[,;:)])/gi, 'Square'],
  [/\bSr\.?(?=\s|$|[,;:)])/gi, 'Senior'],
  [/\bSta\.?(?=\s|$|[,;:)])/gi, 'Station'],
  [/\bSte\.?(?=\s|$|[,;:)])/gi, 'Suite'],
  [/\bStn\.?(?=\s|$|[,;:)])/gi, 'Station'],
  [/\bTech\.?(?=\s|$|[,;:)])/gi, 'Technology'],
  [/\bTer\.?(?=\s|$|[,;:)])/gi, 'Terrace'],
  [/\bTrl\.?(?=\s|$|[,;:)])/gi, 'Trail'],
  [/\bUniv\.?(?=\s|$|[,;:)])/gi, 'University'],
  [/\bVlg\.?(?=\s|$|[,;:)])/gi, 'Village'],
];

function expandStreetOrSaint(source: string): string {
  return source.replace(/\bSt\.?(?=\s|$|[,;:)])/g, (match, offset: number, whole: string) => {
    const before = whole.slice(0, offset).trimEnd();
    const after = whole.slice(offset + match.length);
    const precededByWord = /[A-Za-z0-9]$/.test(before);
    const followsName = /^\s+[A-Z]/.test(after);
    const inSaintContext = /\b(?:of|at|in|to|from|for)$/i.test(before);
    if (followsName && (!precededByWord || inSaintContext)) {
      return 'Saint';
    }
    return 'Street';
  });
}

function expandDriveOrDoctor(source: string): string {
  return source.replace(/\bDr\.?(?=\s|$|[,;:)])/g, (match, offset: number, whole: string) => {
    const before = whole.slice(0, offset).trimEnd();
    const after = whole.slice(offset + match.length);
    const precededByWord = /[A-Za-z0-9]$/.test(before);
    const followsName = /^\s+[A-Z][a-z]/.test(after);
    const inDoctorContext = /\b(?:of|at|in|to|from|for)$/i.test(before);
    if (followsName && (!precededByWord || inDoctorContext)) {
      return 'Doctor';
    }
    return 'Drive';
  });
}

export function expandEnglishAbbreviationsForSpeech(text: string): string {
  if (!text || !/[A-Za-z]/.test(text)) {
    return text;
  }
  const endedWithPeriod = /\.\s*$/.test(text);
  // 路名本身可能以 “Rd.” 结尾，模板再补句号会形成 “Rd..”；先收成一个句号。
  let result = text.replace(/\.{2,}/g, '.');

  // 地址中的 “No. 5” / “#5”。
  result = result.replace(/\bNo\.\s*(?=\d)/gi, 'Number ');
  result = result.replace(/#\s*(?=\d)/g, 'Number ');
  // 美国公路编号：I-95 / US-1 / SR-7。
  result = result.replace(/\bI-(\d+)\b/g, 'Interstate $1');
  result = result.replace(/\bUS[-\s]?(\d+)\b/g, 'US Route $1');
  result = result.replace(/\bSR[-\s]?(\d+)\b/g, 'State Route $1');
  // “Co Rd” 优先于单独的 Co.，避免读成 Company Road。
  result = result.replace(/\bCo\.?\s+Rd\.?(?=\s|$|[,;:)])/gi, 'County Road');

  // St / Dr 有“街道/圣”“车道/医生”两种常见含义，按上下文消歧。
  result = expandStreetOrSaint(result);
  result = expandDriveOrDoctor(result);

  for (const [pattern, replacement] of WORD_ABBREVIATIONS) {
    result = result.replace(pattern, replacement);
  }

  // “&” 读作 and；单独的大写方向缩写展开为完整方向词。
  result = result.replace(/\s*&\s*/g, ' and ');
  result = result.replace(/\b(NE|NW|SE|SW|N|S|E|W)\.?(?=\s|$|[,;:)])/g, (match) => {
    const key = match.replace('.', '');
    return DIRECTIONS[key] ?? match;
  });

  // 收起替换过程中可能产生的多余空格，但保留换行。
  result = result.replace(/[ \t]{2,}/g, ' ');
  // 句末缩写被替换为完整词时会吞掉句号，这里按原句补回，保留语音停顿。
  if (endedWithPeriod && !/[.!?]\s*$/.test(result)) {
    result = `${result.trimEnd()}.`;
  }
  return result;
}
