import type { AssistantToolCard } from '../lib/assistant/tools/types';
import { CardSection } from './assistant-card-primitives';

/**
 * 工具返回的确定性卡片（与模型输出的 ```ui 指令分开）。
 * 目前支持铁路车站、车次、车站大屏、车组 / 字头列表和天气；后续卡片沿用同一入口。
 */
export function AssistantToolCards({ cards }: Readonly<{ cards: AssistantToolCard[] }>) {
  if (cards.length === 0) {
    return null;
  }
  return (
    <div className="assistant-tool-cards">
      {cards.map((card) => {
        if (card.type === 'station') {
          return <StationCard card={card} key={`station-${card.name}-${card.code}`} />;
        }
        if (card.type === 'train') {
          return <TrainCard card={card} key={`train-${card.trainCode}-${card.date}`} />;
        }
        if (card.type === 'board') {
          return (
            <BoardCard
              card={card}
              key={`board-${card.stationCode}-${card.date}-${card.direction}`}
            />
          );
        }
        if (card.type === 'weather') {
          return (
            <WeatherCard
              card={card}
              key={`weather-${card.place}-${card.updatedAt || card.days[0]?.label || ''}`}
            />
          );
        }
        if (card.type === 'list') {
          return <ListCard card={card} key={`list-${card.title}-${card.eyebrow}`} />;
        }
        return null;
      })}
    </div>
  );
}

function StationCard({
  card,
}: Readonly<{ card: Extract<AssistantToolCard, { type: 'station' }> }>) {
  const pinyin =
    card.short && card.short !== card.pinyin ? `${card.pinyin} / ${card.short}` : card.pinyin;
  return (
    <CardSection className="assistant-station-card">
      <div className="assistant-station-head">
        <span className="assistant-station-name">{card.name}</span>
        {card.code ? <span className="assistant-station-code">{card.code}</span> : null}
      </div>
      <p className="assistant-station-meta">
        {[card.bureau, card.city || card.province].filter(Boolean).join(' · ') || '车站档案'}
      </p>
      <dl className="assistant-station-grid">
        <div>
          <dt>拼音</dt>
          <dd>{pinyin || '—'}</dd>
        </div>
        <div>
          <dt>城市码</dt>
          <dd>{card.cityCode || '—'}</dd>
        </div>
        <div>
          <dt>TMIS</dt>
          <dd>{card.tmis || '暂无'}</dd>
        </div>
        <div>
          <dt>同城车站</dt>
          <dd>{card.sameCityCount > 0 ? `${card.sameCityCount} 站` : '—'}</dd>
        </div>
      </dl>
      <p className="assistant-station-source">
        {card.source}
        {card.snapshotVersion ? ` · 快照 ${card.snapshotVersion}` : ''}
      </p>
    </CardSection>
  );
}

function TrainCard({ card }: Readonly<{ card: Extract<AssistantToolCard, { type: 'train' }> }>) {
  const meta = [card.trainType, card.carType, card.runner ? `担当 ${card.runner}` : '']
    .filter(Boolean)
    .join(' · ');
  const time = [card.depart ? `${card.depart} 开` : '', card.arrive ? `${card.arrive} 到` : '']
    .filter(Boolean)
    .join(' · ');
  return (
    <CardSection className="assistant-train-card">
      <div className="assistant-train-head">
        <span className="assistant-train-code">{card.trainCode}</span>
        <span className="assistant-train-date">{card.date}</span>
      </div>
      <p className="assistant-train-route">
        {card.from} <span aria-hidden="true">→</span> {card.to}
      </p>
      {time ? <p className="assistant-train-time">{time}</p> : null}
      {meta ? <p className="assistant-train-meta">{meta}</p> : null}
      {card.stops.length > 0 ? (
        <details className="assistant-train-details">
          <summary>
            经停 {card.stops.length} 站{card.delaysKnown ? ' · 含正晚点' : ''}
          </summary>
          <ol className="assistant-train-stops">
            {card.stops.map((stop, index) => (
              <li key={`${stop.station}-${index}`}>
                <span className="assistant-train-stop-name">{stop.station}</span>
                <span className="assistant-train-stop-time">
                  {[stop.arrive, stop.depart].filter(Boolean).join('/') || '—'}
                  {stop.stopTime > 0 ? ` · 停 ${stop.stopTime} 分` : ''}
                </span>
                {stop.delay ? (
                  <span className="assistant-train-stop-delay">{stop.delay}</span>
                ) : null}
              </li>
            ))}
          </ol>
        </details>
      ) : null}
      <p className="assistant-station-source">数据来源：{card.source}</p>
    </CardSection>
  );
}

function BoardCard({ card }: Readonly<{ card: Extract<AssistantToolCard, { type: 'board' }> }>) {
  const direction =
    card.direction === 'arrival' ? '到达' : card.direction === 'all' ? '到发' : '出发';
  return (
    <CardSection className="assistant-board-card">
      <div className="assistant-station-head">
        <span className="assistant-station-name">{card.stationName}</span>
        <span className="assistant-station-code">{card.stationCode}</span>
        <span className="assistant-board-date">{card.date}</span>
      </div>
      <p className="assistant-station-meta">
        {direction}大屏 · 共 {card.total} 趟
        {card.rows.length < card.total ? `（显示前 ${card.rows.length} 趟）` : ''}
      </p>
      <div className="assistant-board-table-wrapper">
        <table className="assistant-board-table">
          <thead>
            <tr>
              <th scope="col">时刻</th>
              <th scope="col">车次</th>
              <th scope="col">方向</th>
              <th scope="col">站台</th>
              <th scope="col">状态</th>
            </tr>
          </thead>
          <tbody>
            {card.rows.map((row, index) => (
              <tr key={`${row.trainCode}-${row.time}-${index}`}>
                <td>{row.time}</td>
                <td>{row.trainCode}</td>
                <td>
                  {row.kind === 'departure' ? '→' : '←'} {row.otherStation}
                </td>
                <td>{row.platform || '—'}</td>
                <td className={`assistant-board-status is-${row.tone}`}>{row.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="assistant-station-source">数据来源：{card.source}</p>
    </CardSection>
  );
}

function WeatherCard({
  card,
}: Readonly<{ card: Extract<AssistantToolCard, { type: 'weather' }> }>) {
  const bounds = temperatureBounds(card);
  const details = [
    card.current.feels ? `体感 ${card.current.feels}℃` : '',
    card.current.humidity ? `湿度 ${card.current.humidity}%` : '',
    card.current.wind,
  ].filter(Boolean);
  return (
    <CardSection className="assistant-weather-card">
      <div className="assistant-weather-head">
        <span className="assistant-weather-place">{card.place}</span>
        <span className="assistant-weather-updated">{card.updatedAt || card.source}</span>
      </div>
      <div className="assistant-weather-now">
        <span className="assistant-weather-temp">
          {card.current.temp}
          {card.current.temp && card.current.temp !== '--' ? (
            <span className="assistant-weather-unit">℃</span>
          ) : null}
        </span>
        <div className="assistant-weather-now-meta">
          <span className="assistant-weather-condition">
            {card.current.condition || '天气未知'}
          </span>
          <span className="assistant-weather-detail">
            {details.length > 0 ? details.join(' · ') : '体感与湿度暂无数据'}
          </span>
        </div>
      </div>
      {card.days.length > 0 ? (
        <ol className="assistant-weather-days">
          {card.days.map((day, index) => {
            const range = temperatureRangeStyle(day, bounds);
            return (
              <li key={`${day.label}-${day.condition}-${index}`}>
                <span className="assistant-weather-day-label">{day.label}</span>
                <span className="assistant-weather-day-condition">{day.condition}</span>
                <span className="assistant-weather-day-bar" aria-hidden="true">
                  <span
                    className="assistant-weather-day-range"
                    style={{ left: range.left, width: range.width }}
                  />
                </span>
                <span className="assistant-weather-day-temp">
                  {day.low}~{day.high}℃
                </span>
              </li>
            );
          })}
        </ol>
      ) : null}
      {card.alerts.length > 0 ? (
        <ul className="assistant-weather-alerts">
          {card.alerts.map((alert, index) => (
            <li
              className={`assistant-weather-alert ${weatherAlertToneClass(alert.level)}`}
              key={`${alert.title}-${index}`}
            >
              <span className="assistant-weather-alert-level">
                {alert.level ? `${alert.level}预警` : '气象预警'}
              </span>
              <span className="assistant-weather-alert-title">{alert.title}</span>
              {alert.issuedAt ? (
                <span className="assistant-weather-alert-time">{alert.issuedAt} 发布</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {card.yesterday ? (
        <p className="assistant-weather-yesterday">
          昨天 {card.yesterday.low}~{card.yesterday.high}℃、{card.yesterday.condition}
        </p>
      ) : null}
      <p className="assistant-station-source">数据来源：{card.source}</p>
    </CardSection>
  );
}

/** 轻量列表卡：车组近期担当、车次字头规则等「日期/类型 + 补充 + 数值」的确定性结果。 */
function ListCard({ card }: Readonly<{ card: Extract<AssistantToolCard, { type: 'list' }> }>) {
  return (
    <CardSection className="assistant-list-card">
      <div className="assistant-list-head">
        <span className="assistant-list-title">{card.title}</span>
        <span className="assistant-list-eyebrow">{card.eyebrow}</span>
      </div>
      {card.meta.length > 0 ? (
        <p className="assistant-station-meta">{card.meta.join(' · ')}</p>
      ) : null}
      {card.rows.length > 0 ? (
        <ul className="assistant-list-rows">
          {card.rows.map((row, index) => (
            <li className="assistant-list-row" key={`${row.label}-${row.value}-${index}`}>
              <span className="assistant-list-row-label">{row.label}</span>
              {row.detail ? <span className="assistant-list-row-detail">{row.detail}</span> : null}
              {row.value ? <span className="assistant-list-row-value">{row.value}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="assistant-station-source">{card.footer}</p>
    </CardSection>
  );
}

/** 温度区间条的归一化范围：整段预报 + 当前温度的最低 / 最高值。 */
function temperatureBounds(card: Extract<AssistantToolCard, { type: 'weather' }>): {
  min: number;
  max: number;
} {
  const values = card.days
    .flatMap((day) => [Number(day.low), Number(day.high)])
    .filter((value) => Number.isFinite(value));
  const current = Number(card.current.temp);
  if (Number.isFinite(current)) {
    values.push(current);
  }
  if (values.length === 0) {
    return { min: 0, max: 30 };
  }
  return { min: Math.min(...values), max: Math.max(...values) };
}

/** 单日温度在整段范围内换算成条形图的 left / width 百分比。 */
function temperatureRangeStyle(
  day: { low: string; high: string },
  bounds: { min: number; max: number },
): { left: string; width: string } {
  const low = Number(day.low);
  const high = Number(day.high);
  if (!Number.isFinite(low) || !Number.isFinite(high)) {
    return { left: '0%', width: '0%' };
  }
  const span = Math.max(bounds.max - bounds.min, 1);
  const left = Math.min(Math.max(((low - bounds.min) / span) * 100, 0), 96);
  const width = Math.min(Math.max(((high - low) / span) * 100, 8), 100 - left);
  return { left: `${left}%`, width: `${width}%` };
}

function weatherAlertToneClass(level: string): string {
  switch (level) {
    case '蓝色':
      return 'is-blue';
    case '黄色':
      return 'is-yellow';
    case '橙色':
      return 'is-orange';
    case '红色':
      return 'is-red';
    default:
      return 'is-unknown';
  }
}
