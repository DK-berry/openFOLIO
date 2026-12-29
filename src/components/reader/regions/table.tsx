import { createPortal } from "react-dom";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { MoveHorizontal } from "lucide-react";
import type { ReadingTable, TableCell } from "@/shared/reader-regions";
import { parseValue } from "@/shared/region-value";
import { useCopy, type WorkspaceProps } from "./shared";
import styles from "./regions.module.css";

type CellPoint = { r: number; c: number };
type Edit = CellPoint & { text: string };
type SeriesItem = { value: number | null; label: string; index: number; text: string };

function ComparisonScroll({
  children,
  kind,
  categorical,
}: {
  children: ReactNode;
  kind: "table" | "chart";
  categorical?: boolean;
}) {
  const t = useCopy();
  const ref = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const view = ref.current;
    if (!view) return;
    const measure = () => setWide(view.scrollWidth > view.clientWidth + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(view);
    if (view.firstElementChild) observer.observe(view.firstElementChild);
    measure();
    return () => observer.disconnect();
  }, []);
  const hint = kind === "chart"
    ? t("横向滚动查看完整图表", "Scroll horizontally to see the entire chart")
    : t("横向滚动查看完整表格", "Scroll horizontally to see every column");
  return (
    <div className={styles.scrollFrame}>
      {wide && (
        <small className={styles.scrollHint} data-scroll-hint={kind}>
          <MoveHorizontal size={15} aria-hidden="true" /> {hint}
        </small>
      )}
      <div
        ref={ref}
        data-comparison-scroll={kind}
        data-categorical={categorical}
        className={kind === "chart" ? styles.scroll : styles.grid}
        role={wide ? "region" : undefined}
        aria-label={wide ? hint : undefined}
        tabIndex={wide ? 0 : undefined}
      >
        {children}
      </div>
    </div>
  );
}

function axisLabel(text: string) {
  return text.length > 24 ? text.slice(0, 10) + "…" + text.slice(-10) : text;
}

function Chart({
  values,
  line,
  unit,
  onPick,
  active,
}: {
  values: SeriesItem[];
  line: boolean;
  unit: string;
  onPick: (index: number) => void;
  active?: number;
}) {
  const t = useCopy();
  const numbers = values.flatMap((v) => (v.value === null ? [] : [v.value]));
  if (!numbers.length)
    return (
      <p className={styles.notice}>
        {t("所选对象没有可绘制的数值。", "No measured values for this selection.")}
      </p>
    );
  const low = Math.min(...numbers, 0),
    high = Math.max(...numbers, 0);
  // Allow a full em per glyph, including for non-Latin labels at either edge.
  const slot = Math.max(76, ...values.map(({ label, text }) =>
    12 + 10 * Math.max(axisLabel(label).length, axisLabel(text).length),
  ));
  const width = Math.max(370, values.length * slot + 66);
  const y = (n: number) => 30 + ((high - n) / (high - low || 1)) * 130;
  const x = (i: number) => 58 + ((width - 66) / values.length) * (i + 0.5);
  return (
    <figure className={styles.chart}>
      <figcaption>{unit}</figcaption>
      <ComparisonScroll kind="chart">
        <svg viewBox={"0 0 " + width + " 208"} width={width} height="208" aria-label={unit} role="group">
          {[...new Set([high, low, 0])].map((v) => (
            <g key={v}>
              <line
                x1="50"
                x2={width - 8}
                y1={y(v)}
                y2={y(v)}
                stroke="currentColor"
                strokeOpacity={v === 0 ? 0.4 : 0.13}
              />
              <text x="46" y={y(v) + 4} textAnchor="end">
                {Number(v.toPrecision(3)).toString()}
              </text>
            </g>
          ))}
          {values.map(({ value, label, text, index }, i) => {
            const prev = values[i - 1]?.value;
            return (
              <g key={index} data-chart-row={index} onClick={() => onPick(index)} className={styles.point}>
                <title>
                  {label} · {text || "—"}
                </title>
                <rect
                  x={x(i) - (width - 66) / values.length / 2}
                  y="5"
                  width={(width - 66) / values.length}
                  height="195"
                  fill="transparent"
                />
                {value !== null &&
                  (line ? (
                    <>
                      {prev != null && (
                        <line
                          x1={x(i - 1)}
                          y1={y(prev)}
                          x2={x(i)}
                          y2={y(value)}
                          stroke="var(--accent)"
                          strokeWidth="2"
                        />
                      )}
                      <circle cx={x(i)} cy={y(value)} r="4.5" fill="var(--accent)" />
                    </>
                  ) : (
                    <rect
                      x={x(i) - 16}
                      y={Math.min(y(0), y(value))}
                      width="32"
                      height={Math.max(1, Math.abs(y(0) - y(value)))}
                      rx="3"
                      fill={index === active ? "var(--emerald)" : "var(--accent)"}
                      fillOpacity=".83"
                    />
                  ))}
                <text
                  x={x(i)}
                  y={value === null ? 96 : y(value) + (value < 0 ? 14 : -9)}
                  textAnchor="middle"
                  fontWeight="650"
                >
                  {axisLabel(text) || "—"}
                </text>
                <text x={x(i)} y="192" textAnchor="middle">
                  {axisLabel(label)}
                </text>
              </g>
            );
          })}
        </svg>
      </ComparisonScroll>
    </figure>
  );
}

export function DataTable(props: WorkspaceProps) {
  const t = useCopy();
  const table = props.insight?.transcription ?? props.region.table;
  return table ? (
    <Grid {...props} table={table} />
  ) : (
    <p className={styles.notice}>
      {t(
        "没有可靠对齐的数值列。文字分类、编号和空白不作数值处理，请对照原表或重框。",
        "No reliably aligned measurements. Categories, identifiers and blanks are excluded. Check the source table or recrop.",
      )}
    </p>
  );
}
function Grid({ table, onFocus, advanced, supplement }: WorkspaceProps & { table: ReadingTable }) {
  const t = useCopy();
  const { headers, rows } = table;
  const [edits, setEdits] = useState<Edit[]>([]);
  const [selected, select] = useState<CellPoint>();
  const [draft, setDraft] = useState("");
  const [hidden, hide] = useState<number[]>([]);
  const [chosen, choose] = useState<number[]>(rows.map((_, i) => i));
  const [col, setCol] = useState(1);
  const [chart, show] = useState<"grid" | "bar" | "line">("grid");
  const cell = (r: number, c: number): TableCell => {
    const original = r < 0 ? headers[c] : rows[r][c];
    const edit = edits.findLast((e) => e.r === r && e.c === c);
    return edit
      ? {
          ...original,
          text: edit.text,
          value: r < 0 || !c || !original.rect || table.categorical ? null : parseValue(edit.text),
        }
      : original;
  };
  const title = (c: number) => cell(-1, c).text || t("列 ", "Column ") + (c + 1);
  const numeric = headers.flatMap((_, c) =>
    c && !hidden.includes(c) && rows.some((_, r) => cell(r, c).value !== null) ? [c] : [],
  );
  const metric = numeric.includes(col) ? col : numeric[0];
  const values = chosen
    .slice()
    .sort((a, b) => a - b)
    .map((r) => ({ index: r, label: cell(r, 0).text, ...cell(r, metric ?? 0) }));
  function pick(r: number, c: number) {
    select({ r, c });
    setDraft(cell(r, c).text);
    if (numeric.includes(c)) setCol(c);
    onFocus(cell(r, c)?.rect);
  }
  function reset() {
    hide([]);
    choose(rows.map((_, i) => i));
    select(undefined);
    onFocus();
    show("grid");
    setEdits([]);
    setCol(1);
  }
  const toggle = (xs: number[], i: number) => (xs.includes(i) ? xs.filter((v) => v !== i) : [...xs, i]);
  const focal = selected ? cell(selected.r, selected.c) : undefined;
  return (
    <>
      <div className={styles.bar}>
        <h3>{t("对照原表", "Compare rows")}</h3>
        <button type="button" onClick={reset}>
          {t("恢复原表", "Reset table")}
        </button>
      </div>
      <div className={styles.steps}>
        {headers.map(
          (h, c) =>
            c > 0 && (
              <button
                key={c}
                type="button"
                aria-pressed={!hidden.includes(c)}
                onClick={() => {
                  hide(toggle(hidden, c));
                  select(undefined);
                  onFocus();
                }}
              >
                {title(c)}
              </button>
            ),
        )}
      </div>
      <small>
        {t(
          "点列名显隐，勾选行比较。点任一格定位原图。",
          "Toggle columns, check rows to compare, or pick a cell to locate it.",
        )}
      </small>
      <div className={styles.tools}>
        <button
          type="button"
          onClick={() => choose(chosen.length === rows.length ? [] : rows.map((_, i) => i))}
        >
          {chosen.length === rows.length ? t("清空选择", "Clear rows") : t("全选", "All rows")}
        </button>
        {(["grid", "bar", "line"] as const).map((v) => (
          <button
            key={v}
            type="button"
            disabled={v !== "grid" && !numeric.length}
            data-chart={v}
            aria-pressed={chart === v}
            onClick={() => show(v)}
          >
            {v === "grid" ? t("表格", "Grid") : v === "bar" ? t("柱形", "Bars") : t("折线", "Line")}
          </button>
        ))}
      </div>
      {chart !== "grid" &&
        numeric.length > 0 &&
        supplement &&
        createPortal(
          <>
            <select
              aria-label={t("比较指标", "Metric")}
              value={metric}
              onChange={(e) => setCol(Number(e.target.value))}
            >
              {numeric.map((c) => (
                <option key={c} value={c}>
                  {title(c)}
                </option>
              ))}
            </select>
            {edits.length > 0 && (
              <small>
                {t(
                  "含临时修正，星号标出已改动的单元格。",
                  "Includes temporary corrections. Changed cells have an asterisk.",
                )}
              </small>
            )}
            <Chart
              unit={title(metric)}
              values={values}
              line={chart === "line"}
              active={selected?.r}
              onPick={(r) => pick(r, metric)}
            />
          </>,
          supplement,
        )}
      {table.categorical && (
        <small>
          {t(
            "文字对照表。编号与分类仅用于识别行，不作数值比较。",
            "Text comparison. Identifiers and categories are excluded from charts.",
          )}
        </small>
      )}
      <ComparisonScroll kind="table" categorical={!!table.categorical}>
        <table>
          <thead>
            <tr>
              <th>
                {chosen.length}/{rows.length}
              </th>
              {headers.map(
                (_, c) =>
                  !hidden.includes(c) && (
                    <th key={c}>
                      <button type="button" onClick={() => pick(-1, c)}>
                        {title(c)}
                      </button>
                    </th>
                  ),
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, r) => (
              <tr key={r} data-picked={chosen.includes(r)}>
                <td>
                  <input
                    type="checkbox"
                    checked={chosen.includes(r)}
                    aria-label={cell(r, 0).text || String(r + 1)}
                    onChange={() => choose(toggle(chosen, r))}
                  />
                </td>
                {row.map((_, c) => {
                  if (hidden.includes(c)) return null;
                  const item = cell(r, c);
                  return (
                    <td key={c}>
                      <button
                        type="button"
                        data-cell={r + "-" + c}
                        aria-pressed={selected?.r === r && selected.c === c}
                        onClick={() => pick(r, c)}
                      >
                        {item.text || "—"}
                        {item.shared ? " ↔" : ""}
                        {edits.some((e) => e.r === r && e.c === c) ? " *" : ""}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </ComparisonScroll>
      <small>
        {table.categorical
          ? t(
              "↔ 沿用同组首行标签，点击查看原格。",
              "↔ uses the printed group label. Click to locate the source cell.",
            )
          : t(
              "— 表示缺失，↔ 表示跨列。两者均不按零绘制。",
              "— is missing. ↔ is shared. Neither is plotted as zero.",
            )}
      </small>
      {selected && focal && (
        <div className={styles.stage}>
          <strong>
            {selected.r < 0 ? t("表头", "Header") : cell(selected.r, 0).text} · {title(selected.c)}
          </strong>
          <p>
            {focal.rect
              ? t("原格已标出", "Source cell highlighted")
              : t("空格未定位", "No source cell located")}
            　{focal.text || "—"}
          </p>
          {focal.rect && !focal.shared && (
            <form
              className={styles.tools}
              onSubmit={(e) => {
                e.preventDefault();
                setEdits([...edits, { ...selected, text: draft.trim() }]);
              }}
            >
              <input
                value={draft}
                maxLength={80}
                onChange={(e) => setDraft(e.target.value)}
                aria-label={t("本次修正", "Temporary correction")}
              />
              <button type="submit" disabled={draft.trim() === focal.text}>
                {t("临时修正", "Correct locally")}
              </button>
            </form>
          )}
        </div>
      )}
      {edits.length > 0 && (
        <button
          type="button"
          onClick={() => {
            setEdits(edits.slice(0, -1));
            select(undefined);
            onFocus();
          }}
        >
          {t("撤销修正", "Undo correction")} · {edits.length}
        </button>
      )}
      {advanced && (
        <small>
          {t(
            "每次只画一个指标。误差项保留原文，图形采用中心值。折线依原表顺序连接，缺失处断开。",
            "One metric per chart. Error terms stay in the source. Lines follow the printed row order and break at missing values.",
          )}
        </small>
      )}
    </>
  );
}
