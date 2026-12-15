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
 * 粤语（中国香港）语音文本口语化：
 * 路线规划和界面文案按普通话/繁体书面语生成，直接交给粤语 TTS 会偏书面；
 * 播报前把固定短语换成香港口语说法（如“进入”→“入”、“左转”→“轉左”、“随后”→“跟住”）。
 * 仅影响语音文本，不改展示文案；道路名/地点名保持原样。
 */
export function localizeCantoneseSpeech(text: string): string {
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
  result = result.replace(
    /到达(.+?)附近，目的地在您(左|右)侧，本次导航结束。?|到達(.+?)附近，目的地在您(左|右)側，本次導航結束。?/g,
    (
      _match,
      placeSimplified: string | undefined,
      sideSimplified: string | undefined,
      placeTraditional: string | undefined,
      sideTraditional: string | undefined,
    ) => {
      const place = placeSimplified ?? placeTraditional ?? '';
      const side = (sideSimplified ?? sideTraditional) === '左' ? '左邊' : '右邊';
      return `到咗${place}附近，目的喺你${side}，今次導航完喇。`;
    },
  );
  result = result.replace(/已到达终点。?|已到達終點。?/g, '到咗終點喇。');
  result = result.replace(/开始导航。?|開始導航。?/g, '而家開始導航。');
  result = result.replace(/请继续沿|請繼續沿/g, '繼續沿');
  result = result.replace(/请继续|請繼續/g, '繼續');
  result = result.replace(/步行约|步行約/g, '行約');
  result = result.replace(/行驶约|行駛約/g, '行車約');
  result = result.replace(/步行至终点|步行至終點/g, '行去終點');
  result = result.replace(/步行/g, '行路');
  result = result.replace(/行驶|行駛/g, '行車');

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

  return result;
}
