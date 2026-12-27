/**
 * 粤语 TTS 会把“第 2 个路口”里的阿拉伯数字 2 读成“兩”（第兩個路口），
 * 序数必须写成“第二”。这里把“第 N 个/個”统一转成中文序数。
 */
function toChineseOrdinalNumber(value: number): string {
  const digits = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
  if (!Number.isFinite(value) || value <= 0) return String(value);
  if (value < 10) return digits[value]!;
  if (value === 10) return '十';
  if (value < 20) return `十${digits[value - 10]}`;
  if (value < 100) {
    const tens = Math.floor(value / 10);
    const ones = value % 10;
    return `${digits[tens]}十${ones > 0 ? digits[ones] : ''}`;
  }
  return String(value);
}

/**
 * DeepSeek 粤语实验兜底：实测只加「而家」不足以让它稳定按粤语读；
 * 末尾补一句粤语特征密集的短语，提高整句粤语含量。播放完这句即结束（文本到此为止）。
 */
export const DEEPSEEK_CANTONESE_NAV_TAIL = '記住小心啲，睇住前面條路，有咩事再問我啦。';
export const DEEPSEEK_CANTONESE_ANSWER_TAIL = '講住咁多先，有咩需要就再問我啦。';

export function appendDeepSeekCantoneseTail(
  text: string,
  kind: 'navigation' | 'answer' = 'navigation',
): string {
  const tail = kind === 'answer' ? DEEPSEEK_CANTONESE_ANSWER_TAIL : DEEPSEEK_CANTONESE_NAV_TAIL;
  const trimmed = text.trim();
  if (!trimmed) return tail;
  const separator = /[。！？!?；;，,]$/u.test(trimmed) ? '' : '。';
  return `${trimmed}${separator}${tail}`;
}

/**
 * DeepSeek 等按文本识别语种的 TTS：句首没有粤语标记时补「而家，」。
 * 除首段外，每个分句也调用一次，避免长文本后续分句被识别成普通话。
 */
export function ensureCantoneseLanguageMarker(text: string): string {
  const trimmed = text.trimStart();
  if (!trimmed) return text;
  if (/^(?:而家|喺|過咗|到咗|偏離咗|[，,。.、；;：:])/u.test(trimmed)) {
    return trimmed;
  }
  return `而家，${trimmed}`;
}

/**
 * 粤语（中国香港）语音文本口语化：
 * 路线规划和界面文案按普通话/繁体书面语生成，直接交给粤语 TTS 会偏书面；
 * 播报前把固定短语换成香港口语说法（如“进入”→“入”、“左转”→“轉左”、“随后”→“跟住”）。
 * 仅影响语音文本，不改展示文案；道路名/地点名保持原样。
 */
export function localizeCantoneseSpeech(
  text: string,
  options: { emphasizeLanguage?: boolean } = {},
): string {
  if (!text) return text;
  let result = text;

  // 先处理完整句式，避免后续逐词替换破坏句子结构。
  result = result.replace(
    /已到达上车点，接下来开始打车行程。?|已到達上車點，接下來開始乘車行程。?/g,
    '到咗上車點，跟住開始搭車。',
  );
  result = result.replace(
    /已到达下车点，接下来步行至终点。?|已到達下車點，接下來步行至終點。?/g,
    '到咗落車點，跟住行去終點。',
  );
  // 进入最后纯步行段即结束导航；能判断方向时保留“目的地在您左/右侧”，否则省略。
  result = result.replace(
    /已到达(.+?)附近，目的地在您(左|右)侧，导航结束，请按现场指引步行前往。?|已到達(.+?)附近，目的地在您(左|右)側，導航結束，請按現場指示步行前往。?/g,
    (
      _match,
      placeSimplified: string | undefined,
      sideSimplified: string | undefined,
      placeTraditional: string | undefined,
      sideTraditional: string | undefined,
    ) => {
      const place = placeSimplified ?? placeTraditional ?? '';
      const side = (sideSimplified ?? sideTraditional) === '左' ? '左邊' : '右邊';
      return `到咗${place}附近，目的喺你${side}，導航完喇，請按現場指示行過去。`;
    },
  );
  result = result.replace(
    /已到达(.+?)附近，导航结束，请按现场指引步行前往。?|已到達(.+?)附近，導航結束，請按現場指示步行前往。?/g,
    (_match, placeSimplified: string | undefined, placeTraditional: string | undefined) => {
      const place = placeSimplified ?? placeTraditional ?? '';
      return `到咗${place}附近，導航完喇，請按現場指示行過去。`;
    },
  );
  result = result.replace(/已到达终点。?|已到達終點。?/g, '到咗終點喇。');
  // 实时导航起播句是“开始实时导航。剩余约…”，必须整句转成粤语说法，
  // 否则文本仍以普通话为主，DeepSeek TTS 按文本识别语种时会念成普通话。
  result = result.replace(/实时/g, '即時');
  result = result.replace(/而家(?:开始|開始)(?:即时|即時)(?:导航|導航)。?/g, '而家開始即時導航。');
  result = result.replace(
    /(?<!而家)(?:开始|開始)(?:即时|即時)(?:导航|導航)。?/g,
    '而家開始即時導航。',
  );
  result = result.replace(/剩余约|剩餘約/g, '仲有約');
  result = result.replace(/剩余|剩餘/g, '仲有');
  // 定位中断提醒同样用粤语表达，避免 DeepSeek TTS 按普通话识别。
  result = result.replace(
    /卫星定位信号弱，导航已暂停。?|衛星定位訊號弱，導航已暫停。?/g,
    '衛星定位訊號弱，導航暫停咗。',
  );
  result = result.replace(/卫星定位信号弱|衛星定位訊號弱/g, '衛星定位訊號弱');
  result = result.replace(/导航已暂停|導航已暫停/g, '導航暫停咗');
  // 偏航提醒同样要听起来是粤语，否则 DeepSeek 会按普通话读。
  result = result.replace(
    /已偏离路线，正在重新规划。?|已偏離路線，正在重新規劃。?/g,
    '偏離咗路線，而家重新規劃緊。',
  );
  result = result.replace(/已偏离路线。?|已偏離路線。?/g, '偏離咗路線。');
  result = result.replace(/而家(?:开始|開始)(?:导航|導航)。?/g, '而家開始導航。');
  result = result.replace(/(?<!而家)(?:开始|開始)(?:导航|導航)。?/g, '而家開始導航。');
  result = result.replace(/请继续沿|請繼續沿/g, '繼續沿');
  result = result.replace(/请继续|請繼續/g, '繼續');
  result = result.replace(/步行约|步行約/g, '行約');
  result = result.replace(/行驶约|行駛約/g, '行車約');
  result = result.replace(/步行至终点|步行至終點/g, '行去終點');
  result = result.replace(/步行/g, '行路');
  result = result.replace(/行驶|行駛/g, '行車');

  // 固定指令中的交通設施用香港口語；不替換任意含「燈」的地名。
  result = result.replace(/在(?:信号灯|號誌)路口/g, '喺交通燈路口');
  result = result.replace(/前方(?:信号灯|號誌)路口[请請]/g, '前面交通燈路口請');
  result = result.replace(/的(?:信号灯|號誌)[处處]/g, '嘅交通燈位');
  result = result.replace(/[请請]使用(最?)([左右])[侧側]/g, '請行$1$2邊');
  result = result.replace(/[请請]使用左起第/g, '請行由左邊數第');
  result = result.replace(
    /第\s*(\d+)\s*(?=(?:或第|[条條][车車]道))/g,
    (_match, n: string) => `第${toChineseOrdinalNumber(Number(n))}`,
  );
  result = result.replace(/[条條][车車]道/g, '條行車線').replace(/[边邊][车車]道/g, '邊行車線');
  // 路口与通过提示。
  result = result.replace(/通过第一个路口|通過第一個路口/g, '過咗第一個路口');
  result = result.replace(/通过第二个路口|通過第二個路口/g, '過咗第二個路口');
  result = result.replace(/在第\s*(\d+)\s*[个個]路口/g, '喺第 $1 個路口');
  // 序数用中文数字，避免粤语 TTS 把“第 2”读成“第兩”。
  result = result.replace(
    /第\s*(\d+)\s*[個个]/g,
    (_match, value: string) => `第${toChineseOrdinalNumber(Number(value))}個`,
  );
  result = result.replace(/在道路尽头|在道路盡頭/g, '去到路尾');
  result = result.replace(/前方路口请|前方路口請/g, '前面路口請');

  // 距离与顺序连接词。
  result = result.replace(/前方约\s*(\d+)\s*格/g, '前面約 $1 格');
  result = result.replace(/前方約\s*(\d+)\s*格/g, '前面約 $1 格');
  result = result.replace(/前方/g, '前面');
  result = result.replace(/约\s*(\d+)\s*格后/g, '約 $1 格後');
  result = result.replace(/随后约|隨後約/g, '跟住約');
  result = result.replace(/全程约/g, '全程約');
  result = result.replace(/约\s*(\d+)\s*分钟/g, '約 $1 分鐘');
  result = result.replace(/分钟/g, '分鐘');
  result = result.replace(/接下来|接下來/g, '跟住');
  result = result.replace(/到达上车点|到達上車點/g, '到上車點');
  result = result.replace(/到达下车点|到達下車點/g, '到落車點');
  result = result.replace(/到达终点|到達終點/g, '到終點');
  result = result.replace(/已到达|已到達/g, '到咗');
  result = result.replace(/到达|到達/g, '到');

  // 转向与进入动作。
  result = result.replace(/向左前方，进入|向左前方，進入/g, '向左前，入');
  result = result.replace(/向右前方，进入|向右前方，進入/g, '向右前，入');
  result = result.replace(/左转，进入|左轉，進入/g, '轉左，入');
  result = result.replace(/右转，进入|右轉，進入/g, '轉右，入');
  result = result.replace(/直行，进入|直行，進入/g, '直行，入');
  result = result.replace(/进入|進入/g, '入');
  result = result.replace(/向左前方/g, '向左前');
  result = result.replace(/向右前方/g, '向右前');
  result = result.replace(/左转|左轉/g, '轉左');
  result = result.replace(/右转|右轉/g, '轉右');

  // 其他书面语尾。
  result = result.replace(/目的地在您左侧/g, '目的喺你左邊');
  result = result.replace(/目的地在您右侧/g, '目的喺你右邊');
  result = result.replace(/您/g, '你');
  result = result.replace(/本次导航结束|本次導航結束/g, '今次導航完喇');
  result = result.replace(/导航结束|導航結束/g, '導航完喇');

  // DeepSeek 等按文本识别语种的 TTS：句首没有粤语标记时补一个「而家，」，
  // 让整段（包括问一问的回答）明确落到粤语，而不是被当成普通话。
  if (options.emphasizeLanguage) {
    result = ensureCantoneseLanguageMarker(result);
  }
  return result;
}
