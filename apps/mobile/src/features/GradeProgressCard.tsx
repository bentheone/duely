import React from 'react';
import { View } from 'react-native';
import Svg, { Circle, Line } from 'react-native-svg';
import { formatMark } from '@duely/shared';
import { Card, Gap, T } from '@/components/ui';
import { FONTS, useTheme } from '@/lib/theme';

export interface GradeProgress {
  semesterName: string;
  average: number | null;
  outOf: number;
  target: number | null;
  /** Share of the semester's marks recorded, 0–1. */
  covered: number;
  marks: number;
  courses: { id: string; name: string; color: string; value: number | null }[];
}

const RING = 88;
const STROKE = 9;

/** Today: the semester's average so far as a ring against the aim, with a bar per course. */
export function GradeProgressCard({ g, onPress }: { g: GradeProgress; onPress: () => void }) {
  const { c, course } = useTheme();
  const r = (RING - STROKE) / 2;
  const circ = 2 * Math.PI * r;
  const frac = g.average == null ? 0 : Math.min(1, g.average / g.outOf);
  const aimFrac = g.target == null ? null : Math.min(1, g.target / g.outOf);
  // Aim tick on the ring (12 o'clock = 0, clockwise).
  const tick =
    aimFrac == null
      ? null
      : (() => {
          const a = aimFrac * 2 * Math.PI - Math.PI / 2;
          const cx = RING / 2;
          return {
            x1: cx + (r - 8) * Math.cos(a),
            y1: cx + (r - 8) * Math.sin(a),
            x2: cx + (r + 8) * Math.cos(a),
            y2: cx + (r + 8) * Math.sin(a),
          };
        })();
  const gap = g.target != null && g.average != null ? g.target - g.average : null;
  const verdict =
    g.average == null
      ? 'Add your first marks to see how the semester is going.'
      : gap == null
        ? 'Set an aim in Grading rules to see how close you are.'
        : gap <= 0
          ? `On track for your aim of ${formatMark(g.target)}.`
          : gap <= 0.5
            ? `Nearly there: ${formatMark(gap)} below your aim of ${formatMark(g.target)}.`
            : `${formatMark(gap)} below your aim of ${formatMark(g.target)}. Every mark from here counts.`;
  const shown = g.courses.slice(0, 6);

  return (
    <Card onPress={onPress}>
      <View
        accessible
        accessibilityRole="button"
        accessibilityLabel={`${g.semesterName} so far: ${formatMark(g.average)} out of ${g.outOf}. ${verdict}`}
        accessibilityHint="Opens grades"
        style={{ flexDirection: 'row', alignItems: 'center', gap: 18 }}
      >
        <View style={{ width: RING, height: RING, alignItems: 'center', justifyContent: 'center' }}>
          <Svg width={RING} height={RING} style={{ position: 'absolute' }}>
            <Circle
              cx={RING / 2}
              cy={RING / 2}
              r={r}
              stroke={c.border}
              strokeWidth={STROKE}
              fill="none"
            />
            <Circle
              cx={RING / 2}
              cy={RING / 2}
              r={r}
              stroke={c.text}
              strokeWidth={STROKE}
              fill="none"
              strokeLinecap="round"
              strokeDasharray={`${circ * frac} ${circ}`}
              transform={`rotate(-90 ${RING / 2} ${RING / 2})`}
            />
            {tick ? (
              <Line {...tick} stroke={c.muted} strokeWidth={2} strokeLinecap="round" />
            ) : null}
          </Svg>
          <T style={{ fontFamily: FONTS.display, fontSize: 24, lineHeight: 28 }}>
            {formatMark(g.average, 1)}
          </T>
          <T v="small" tone="muted" style={{ lineHeight: 14 }}>
            / {g.outOf}
          </T>
        </View>
        <View style={{ flex: 1, gap: 4 }}>
          <T v="item">{g.semesterName} so far</T>
          <T v="meta" tone="muted">
            {verdict}
          </T>
          <T v="small" tone="faint">
            {g.marks} {g.marks === 1 ? 'mark' : 'marks'} in · {Math.round(g.covered * 100)}% of the
            semester's marks
          </T>
        </View>
      </View>
      {shown.some((x) => x.value != null) ? (
        <>
          <Gap h={16} />
          <View style={{ gap: 10 }}>
            {shown.map((x) => (
              <View key={x.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <T v="small" numberOfLines={1} style={{ width: 84 }}>
                  {x.name}
                </T>
                <View
                  style={{
                    flex: 1,
                    height: 8,
                    borderRadius: 4,
                    backgroundColor: c.border,
                    overflow: 'visible',
                    justifyContent: 'center',
                  }}
                >
                  {x.value != null ? (
                    <View
                      style={{
                        width: `${Math.min(100, (x.value / g.outOf) * 100)}%`,
                        height: 8,
                        borderRadius: 4,
                        backgroundColor: course(x.color),
                      }}
                    />
                  ) : null}
                  {aimFrac != null ? (
                    <View
                      style={{
                        position: 'absolute',
                        left: `${aimFrac * 100}%`,
                        width: 2,
                        height: 14,
                        marginLeft: -1,
                        borderRadius: 1,
                        backgroundColor: c.muted,
                      }}
                    />
                  ) : null}
                </View>
                <T
                  v="small"
                  tone={x.value == null ? 'faint' : 'muted'}
                  style={{ width: 36, textAlign: 'right' }}
                >
                  {formatMark(x.value, 1)}
                </T>
              </View>
            ))}
          </View>
        </>
      ) : null}
    </Card>
  );
}
