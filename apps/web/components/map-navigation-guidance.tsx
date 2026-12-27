import type { MapRoadLaneMovement } from '@yct/contracts';
import type { GuidancePresentation } from '../lib/map-navigation/guidance-presentation';
import styles from './map-navigation-guidance.module.css';

// Keep the same baseline on mixed lanes. In particular ↰ is not interchangeable with ↖ (merge).
const arrows: Record<MapRoadLaneMovement, string> = {
  left: 'M12 22V13Q12 8 7 8H2M7 3L2 8L7 13',
  right: 'M4 22V13Q4 8 9 8H14M9 3L14 8L9 13',
  straight: 'M8 22V2M2 8L8 2L14 8',
  uturn: 'M14 22V8A5.5 5.5 0 0 0 3 8V14M0 10L3 14L7 10',
  merge_left: 'M13 22V14L3 4M3 12V4H11',
  merge_right: 'M3 22V14L13 4M13 12V4H5',
};

/** Render inside the instruction button, never as a second interactive overlay. */
export function NavigationGuidance({ presentation }: { presentation: GuidancePresentation }) {
  const { signal, toward, lanes } = presentation;
  return (
    <span className={styles.panel} aria-hidden="true" dir="ltr">
      {signal || toward ? (
        <span className={styles.caption}>
          {signal ? (
            <span className={styles.signal}>
              <svg
                viewBox="0 0 12 22"
                width="11"
                height="18"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                aria-hidden="true"
              >
                <rect x="1" y="1" width="10" height="20" rx="3" />
                {[5.5, 11, 16.5].map((y) => (
                  <circle key={y} cx="6" cy={y} r="1.5" />
                ))}
              </svg>
              {signal}
            </span>
          ) : null}
          {toward ? (
            <bdi className={styles.toward} title={toward}>
              {toward}
            </bdi>
          ) : null}
        </span>
      ) : null}
      {lanes.length ? (
        <span className={styles.lanes}>
          {lanes.map((lane, index) => (
            <span
              key={index}
              className={styles.lane}
              data-recommended={lane.recommended}
              title={lane.label}
            >
              <svg
                viewBox={`-1 0 ${16 * lane.movements.length + 2} 24`}
                height="24"
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                {lane.movements.map((turn, j) => (
                  <path key={turn} transform={`translate(${j * 16} 0)`} d={arrows[turn]} />
                ))}
              </svg>
            </span>
          ))}
        </span>
      ) : null}
    </span>
  );
}
