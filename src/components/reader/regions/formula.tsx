import { Fragment, useRef, useEffect, useState, useMemo } from "react";
import { createPortal } from "react-dom";
import type { FormulaSymbol, ReadingRegion } from "@/shared/reader-regions";
import { rectStyle } from "../types";
import { MathText, plainLabel } from "./math-text";
import { relative } from "./actions";
import { Evidence, Stepper, useCopy, type WorkspaceProps } from "./shared";
import styles from "./regions.module.css";

type Copy = ReturnType<typeof useCopy>;
type Step = { expression: string; reason: string; symbol?: string; symbolIndex?: number };
function operator(s: string, t: Copy) {
  const defs: Record<string, string> = {
    "∑": t("在指定的索引范围内，把各项相加。", "Sum the terms across the indicated indices."),
    "∏": t("在给定范围内将各项连乘。", "Multiply all the indexed factors."),
    "∫": t("把局部贡献沿指定变量累积起来。", "Accumulate contributions along the integration variable."),
    "√": t(
      "取平方根。若它在分母，会减弱分子的量级。",
      "Take the square root. In a denominator this can reduce the scale of the numerator.",
    ),
    softmax: t(
      "逐项取指数，再除以指数之和，得到和为 1 的权重。",
      "Exponentiate each entry and divide by the sum to get weights adding up to one.",
    ),
    sigmoid: t("将实数压到 0 和 1 之间。", "Map a real input into the interval between zero and one."),
    tanh: t("将实数映射到 −1 与 1 之间。", "Map a real input into the interval between −1 and 1."),
    layernorm: t(
      "沿指定特征维度做归一化，再按参数缩放和平移。",
      "Normalize across feature dimensions, then apply learned scale and shift.",
    ),
    "=": t("等号左右给出同一个量。", "Both sides represent the same quantity."),
    "≤": t("左侧是右侧的下界。", "The left side is a lower bound for the right side."),
    "≥": t("左侧不小于右侧。", "The left side is greater than or equal to the right side."),
    "≠": t("左右两边取值不相等。", "The two sides are not equal."),
    "+": t("合并相加的项，留意它们的量纲或形状。", "Add the terms, checking compatible units or shapes."),
    "−": t("减去后一项，或对单项取负。", "Subtract the following term or negate a single term."),
    "∗": t("表示卷积或其他双目复合运算，结合上下文确认定义。", "Convolution or binary star operator; check the surrounding definition."),
    "*": t("表示卷积、乘法或特定共轭/最优标记，请对照原文。", "Convolution, multiplication, or special star notation; check the source."),
    "·": t("点乘或标量/矩阵乘法，留意左右两项的维度匹配。", "Dot or scalar/matrix product; verify matching dimensions."),
    "⋅": t("点乘或标量/矩阵乘法，留意左右两项的维度匹配。", "Dot or scalar/matrix product; verify matching dimensions."),
    "→": t("表示映射方向、极限趋近或数据流向。", "Indicates mapping, limit approach, or directional flow."),
    "←": t("表示赋值或反向依赖方向。", "Indicates assignment or reverse dependency."),
    "⇒": t("表示逻辑蕴含或由前式推出后式。", "Indicates logical implication from left to right."),
  };
  return defs[s.toLowerCase()] ?? "";
}

export function derive(region: ReadingRegion, t: Copy): Step[] {
  const rows = region.text.split("\n");
  const main = rows.find((row) => /[=≤≥≈]/.test(row));
  const steps: Step[] = [];
  if (!main) return steps;
  const symbols = region.symbols ?? [];
  if (region.matrix) return [];
  const equation = main.split(/\s*=\s*/);
  const rhs = equation.slice(1).join(" = ");
  const i = rows.indexOf(main);
  const numerator = rows[i - 1]?.trim();
  const denominator = rows[i + 1]?.trim();
  // Only reconstruct a stacked fraction when the surrounding function,
  // superscript and denominator are all visible and spatially consistent.
  const root = symbols.find((s) => s.text === "√");
  const scale = symbols.find((s) => s.text.replace("_", "") === denominator);
  const fn = rhs.match(/^(\p{L}+)\(\s*√\s*\)\s*(\p{L}+)$/u);
  if (
    fn &&
    root &&
    scale &&
    numerator &&
    /^[A-Z]{2}T$/.test(numerator) &&
    root.rect.x < scale.rect.x &&
    Math.abs(root.rect.x - scale.rect.x) < 0.035
  ) {
    const product = numerator[0] + " " + numerator[1] + "ᵀ";
    const divisor = "√" + scale.text;
    const weights = fn[1] + "(" + product + " / " + divisor + ")";
    steps.push(
      {
        expression: product,
        symbol: numerator[1],
        reason: t(
          "先转置 " + numerator[1] + "，再与 " + numerator[0] + " 相乘，得到每对向量的内积。",
          "Transpose " +
            numerator[1] +
            " and multiply by " +
            numerator[0] +
            " to form pairwise dot products.",
        ),
      },
      {
        expression: product + " / " + divisor,
        symbol: scale.text,
        reason: t(
          "将每个内积除以 " + divisor + "，缩小数值跨度。",
          "Divide each dot product by " + divisor + " to reduce its scale.",
        ),
      },
      {
        expression: weights,
        symbol: fn[1],
        reason:
          operator(fn[1], t) || t("把缩放结果送入这个函数。", "Apply the function to the scaled result."),
      },
      {
        expression: weights + " " + fn[2],
        symbol: fn[2],
        reason: t(
          "最后才右乘 " + fn[2] + "，按所得系数组合它的各行。",
          "Finally multiply by " + fn[2] + " on the right to combine its rows using those coefficients.",
        ),
      },
    );
    return steps;
  }
  // The PDF text layer is not a linear transcription of a stacked formula.
  if (region.uncertainGlyphs || symbols.some((s) => s.part || /[_^]/.test(s.text))) {
    return symbols.flatMap((s, symbolIndex) => {
      const meaning = operator(s.text.split(/[_^]/)[0], t);
      return meaning && /^[∑∫∏√]/.test(s.text)
        ? [{ expression: s.text, symbol: s.text, symbolIndex, reason: meaning }]
        : [];
    });
  }
  if (rows.length === 1) {
    // Parse balanced nested calls from inside out, preserving the original
    // operands. Broken delimiters never become reconstructed equations.
    const stack: number[] = [];
    for (let pos = 0; pos < rhs.length; pos++) {
      if (rhs[pos] === "(") stack.push(pos);
      if (rhs[pos] === ")" && stack.length) {
        const left = stack.pop()!;
        const name = rhs.slice(0, left).match(/(\p{L}[\p{L}\d_]*)\s*$/u);
        if (!name) continue;
        const expression = rhs.slice(left - name[0].length, pos + 1);
        const input = rhs.slice(left + 1, pos).trim();
        if (!input || expression.length > 110) continue;
        if (input.includes("+") && steps.length && input.includes(steps.at(-1)!.expression))
          steps.push({ expression: input, reason: operator("+", t), symbol: "+" });
        steps.push({
          expression,
          reason:
            operator(name[1], t) ||
            t(
              "将 " + input + " 作为 " + name[1] + " 的输入。",
              "Use " + input + " as input to " + name[1] + ".",
            ),
          symbol: name[1],
        });
      }
    }
    if (stack.length) steps.length = 0;
    if (rhs.includes("+") && !steps.some((s) => s.symbol === "+"))
      steps.push({ expression: rhs, reason: operator("+", t), symbol: "+" });
  }
  for (const symbol of symbols) {
    if (!["∑", "∏", "∫", "√", "≤"].includes(symbol.text)) continue;
    steps.push({ expression: symbol.text, reason: operator(symbol.text, t), symbol: symbol.text });
  }
  if (equation.length >= 2) {
    for (const [i, part] of equation.slice(1, 7).entries()) {
      steps.push({
        expression: rows.length === 1 ? equation[i] + " = " + part : equation[i],
        reason:
          rows.length === 1
            ? t(
                "把右侧结果代回左边的 " + equation[i] + "。",
                "Substitute the result for " + equation[i] + " on the left.",
              )
            : t(
                "在原式中核对求值范围和上下标，再把右侧结果赋给左边的量。",
                "Check limits and indices in the original before assigning the result to the left side.",
              ),
        symbol: "=",
      });
    }
  }
  return steps.slice(0, 12);
}

function mentionList(symbol: FormulaSymbol) {
  const compact = symbol.text.replace("_", "");
  const definition = symbol.mentions.find(
    (e) =>
      e.text.includes("dimension " + compact) ||
      e.text.includes(compact + " is ") ||
      e.text.includes("denote " + compact) ||
      e.text.includes(compact + " ∈"),
  );
  const size = symbol.mentions.find((e) => e.text.includes(compact + " =") && /=\s*\d|×\s*\d/.test(e.text));
  return Array.from(new Set([definition, size, ...symbol.mentions])).filter((e) => !!e);
}

// The numerical example is local. Read a dimension only from a contiguous
// equality in a matched excerpt. Unrelated numbers (e.g. footnotes) are not
// parameters, and the user can change the illustrative dot products.
function ScaleExample({ symbol, advanced }: { symbol: FormulaSymbol; advanced: boolean }) {
  const t = useCopy();
  const [value, setValue] = useState(1);
  const key = symbol.text.replace("_", "");
  if (!/^\p{L}\w{0,12}$/u.test(key)) return null;
  const regex = new RegExp(
    "(?:^|[^\\p{L}\\d])" + key + "\\s*=\\s*(?:[\\p{L} /_]+\\s*=\\s*){0,4}(\\d{1,5})(?![\\d.]\\d)",
    "u",
  );
  const source = symbol.mentions.find((m) => regex.test(m.text));
  const dimension = Number(source?.text.match(regex)?.[1]);
  if (!Number.isSafeInteger(dimension) || dimension < 1) return null;
  const raw = 1 / (1 + Math.exp(-value));
  const scaled = 1 / (1 + Math.exp(-value / Math.sqrt(dimension)));
  const pct = (n: number) => (n * 100).toFixed(1) + "%";
  return (
    <section className={styles.stage}>
      <strong>{t("试算 · 两个分数如何分配权重", "Example · splitting weight between two scores")}</strong>
      <small>
        {t("示例输入自设，维度取自 ", "Illustrative inputs. Dimension from ")}p.{source!.page} ·{" "}
        {symbol.text} = {dimension}
      </small>
      <label>
        {t("原始分数", "Raw scores")}　[{value}, 0]
        <input
          type="range"
          min="-12"
          max="12"
          step="1"
          value={value}
          onChange={(e) => setValue(Number(e.target.value))}
        />
      </label>
      <div>
        {t("不缩放", "Unscaled")}　{pct(raw)} / {pct(1 - raw)}
      </div>
      <div>
        {t("除以", "Divide by")} √{dimension}　{pct(scaled)} / {pct(1 - scaled)}
      </div>
      {advanced ? (
        <p>
          exp({value} / √{dimension}) ÷ (exp({value} / √{dimension}) + 1) ≈ {scaled.toFixed(4)}
        </p>
      ) : (
        <p>{t("两项分数越接近，分到的权重越接近。", "Closer scores split the weight more evenly.")}</p>
      )}
    </section>
  );
}

function Indexed({ text }: { text: string }) {
  const bars = text.length > 2 && text.startsWith("|") && text.endsWith("|");
  const [name, ...sub] = (bars ? text.slice(1, -1) : text).split("_");
  return (
    <>
      {bars && "|"}
      {name}
      {sub.length > 0 && (
        <sub>
          {sub[0]}
          {sub.length > 1 && <sub>{sub.slice(1).join("_")}</sub>}
        </sub>
      )}
      {bars && "|"}
    </>
  );
}

function PrintedSymbol({ text }: { text: string }) {
  const [lower, ...upper] = text.split("^");
  return (
    <span aria-label={text}>
      <Indexed text={lower} />
      {upper.length > 0 && (
        <sup>
          <Indexed text={upper.join("^")} />
        </sup>
      )}
    </span>
  );
}

export function Formula({
  region,
  advanced,
  insight,
  onFocus,
  surface,
  onSource,
  onExplore,
  supplement,
  onSymbolVisit,
}: WorkspaceProps & { onSymbolVisit: (index: number) => void }) {
  const t = useCopy();
  const symbolList = useRef<HTMLDivElement>(null);
  const [selected, select] = useState(0),
    [index, setIndex] = useState(0);
  const [corrections, correct] = useState<Record<number, string>>({});
  const overlay = useMemo(
    () =>
      insight?.mode === "image"
        ? insight.symbols.flatMap(({ label, rect }) => (rect ? [{ text: label, rect, mentions: [] }] : []))
        : [],
    [insight],
  );
  const symbols: FormulaSymbol[] = overlay.length ? overlay : (region.symbols ?? []);
  const steps = insight?.steps.length ? insight.steps : overlay.length ? [] : derive(region, t);
  const current = symbols[selected];
  const print = (text: string) =>
    overlay.length ? (
      <MathText text={text} symbol />
    ) : text.includes("□") ? (
      text + t(" 需核对", " Check original")
    ) : (
      <PrintedSymbol text={text} />
    );
  // Keep position metadata out of the printed math. Repeated numbers and
  // operators get the same accessible ordinal without a badge on every chip.
  const positions = new Map<string, number[]>();
  symbols.forEach((s, i) => {
    const group = positions.get(s.text) ?? [];
    group.push(i);
    positions.set(s.text, group);
  });
  function occurrence(i: number, short = false) {
    const group = positions.get(symbols[i].text)!;
    if (group.length < 2) return "";
    const n = group.indexOf(i) + 1;
    return short
      ? t(`第 ${n} 处`, `No. ${n}`)
      : t(`第 ${n} 处，共 ${group.length} 处`, `Occurrence ${n} of ${group.length}`);
  }
  function accessibleName(i: number) {
    return [corrections[i] || plainLabel(symbols[i].text), occurrence(i)].filter(Boolean).join(" · ");
  }
  const edited = corrections[selected];
  const ai =
    edited || current?.text.includes("□")
      ? undefined
      : insight?.symbols.find(
          (s) => s.label === current?.text && (!overlay.length || s.rect === current.rect),
        );
  const mentions = current && !edited ? mentionList(current) : [];
  const meaning = current ? operator(edited || current.text.split(/[_^]/)[0], t) : "";
  const source = mentions
    .map((m) => m.text)
    .join(" ")
    .replace(/\s+/g, " ");
  const roles =
    /queries .{0,55}matrix ([A-Z])\. The keys and values .{0,56}matrices ([A-Z]) and ([A-Z])\b/i.exec(
      source,
    );
  const inputRole = !edited && roles?.slice(1).indexOf(current?.text);
  const scaling =
    !Object.keys(corrections).length &&
    steps.length === 4 &&
    steps[0].expression.endsWith("ᵀ") &&
    steps[2].expression.startsWith("softmax(")
      ? symbols.find((s) => s.text === (steps[1] as Step).symbol)
      : undefined;
  useEffect(() => {
    onFocus(current?.rect);
  }, [current, onFocus]);
  const change = (next: number) => {
    setIndex(next);
    const step: Step = steps[next];
    const match = step?.symbolIndex ?? symbols.findIndex((s) => s.text === step?.symbol);
    if (match >= 0) select(match);
  };
  const selectSymbol = (i: number) => {
    onSymbolVisit(i);
    select(i);
    if (scaling && symbols[i].text === "√") {
      setIndex(1);
      return;
    }
    const step = steps.findIndex((v: Step) =>
      v.symbolIndex !== undefined ? v.symbolIndex === i : v.symbol === symbols[i].text,
    );
    if (step >= 0) setIndex(step);
  };
  if (!current)
    return (
      <p className={styles.notice}>
        {t(
          "没有可核对的符号。请重框原式，或尝试视觉解读。",
          "No reliable symbols. Recrop the expression or try vision analysis.",
        )}
      </p>
    );
  return (
    <>
      {surface &&
        createPortal(
          symbols.map((s, i) => (
            <button
              key={i}
              type="button"
              className={styles.hotspot}
              aria-pressed={i === selected}
              style={rectStyle(relative(s.rect, region.rect))}
              title={accessibleName(i)}
              aria-label={accessibleName(i)}
              onClick={() => {
                selectSymbol(i);
                // A long list may put the selected chip several rows below
                // the viewport. Keep the crop in view on short screens.
                const list = symbolList.current;
                const pane = list?.closest("section");
                if (
                  (pane && pane.scrollHeight > pane.clientHeight) ||
                  (surface.parentElement && getComputedStyle(surface.parentElement).position === "sticky")
                )
                  list
                    ?.querySelectorAll("[data-symbol]")
                    [i]?.scrollIntoView({ block: "nearest", inline: "nearest" });
              }}
            />
          )),
          surface,
        )}
      {scaling &&
        supplement &&
        createPortal(<ScaleExample symbol={scaling} advanced={advanced} />, supplement)}
      <div className={styles.bar}>
        <h3>{t("点选符号", "Inspect a symbol")}</h3>
        <small role="status">
          {occurrence(selected) || t("以上方原式为准", "Check against the original")}
        </small>
      </div>
      {!!overlay.length && (
        <small>
          {t(
            "AI 标记可能遗漏符号或位置有偏差。点按重复符号可查看出现次序，请对照上方各自高亮。",
            "AI labels may be missing or misplaced. Select a repeated symbol to see its position. Compare each highlight with the original.",
          )}
        </small>
      )}
      {!overlay.length && region.uncertainGlyphs && (
        <p className={styles.notice}>
          {t(
            "部分字形、重音或括号的编码不明确。只列可定位的符号，请放大原式核对或重框一行。",
            "Some glyphs, accents or delimiters are ambiguous. Zoom in or recrop one row to check these partial labels.",
          )}
        </p>
      )}
      {!overlay.length && region.matrix && (
        <small>
          {t(
            "按矩阵行查看可定位项，省略号请对照原式。",
            "Inspect entries by row. Check ellipses in the original.",
          )}
        </small>
      )}
      <div ref={symbolList} className={styles.steps}>
        {symbols.map((s, i) => (
          <Fragment key={i}>
            {(s.part !== symbols[i - 1]?.part || s.row !== symbols[i - 1]?.row) && (
              <small className={styles.mathRow}>
                {s.row !== undefined
                  ? t("可读行 ", "Readable row ") + (s.row + 1)
                  : s.part === "numerator"
                    ? t("分子", "Numerator")
                    : s.part === "denominator"
                      ? t("分母", "Denominator")
                      : t("接原式", "Continue")}
              </small>
            )}
            <button
              type="button"
              key={i}
              data-symbol={s.text}
              aria-label={accessibleName(i)}
              title={accessibleName(i)}
              aria-pressed={selected === i}
              onClick={() => selectSymbol(i)}
            >
              {corrections[i] ? corrections[i] + " *" : print(s.text)}
              {occurrence(i) && /[\p{L}∑∏∫]/u.test(s.text) && (
                <small className={styles.occurrence}>{occurrence(i, true)}</small>
              )}
            </button>
          </Fragment>
        ))}
      </div>
      <details className={styles.details} key={selected}>
        <summary>{t("修正符号", "Correct symbol")}</summary>
        <form
          className={styles.tools}
          onSubmit={(e) => {
            e.preventDefault();
            const value = String(new FormData(e.currentTarget).get("symbol") ?? "").trim();
            const next = { ...corrections };
            if (value && value !== current.text) next[selected] = value;
            else delete next[selected];
            correct(next);
          }}
        >
          <input
            key={edited || current.text}
            name="symbol"
            defaultValue={edited || current.text}
            maxLength={36}
            required
            aria-label={t("图中符号", "Printed symbol")}
          />
          <button type="submit">{t("临时修正", "Correct locally")}</button>
          {edited && (
            <button
              type="button"
              onClick={() => {
                const next = { ...corrections };
                delete next[selected];
                correct(next);
              }}
            >
              {t("撤销修正", "Undo correction")}
            </button>
          )}
        </form>
        <small>
          {t(
            "仅修改本次符号标记。修正后停用自动推演，关闭后清除。",
            "Changes apply to this label only. Automatic derivations pause until edits are undone or closed.",
          )}
        </small>
      </details>
      {!Object.keys(corrections).length && steps.length > 0 && (
        <section className={styles.stage}>
          <small>
            {insight?.steps.length
              ? t("AI 推演", "AI reasoning")
              : t("解释性推演 · 计算顺序", "Interpretation · order of operations")}
          </small>
          <h3>
            {!insight?.steps.length && (steps[index] as Step)?.symbolIndex !== undefined ? (
              <PrintedSymbol text={steps[index].expression} />
            ) : (
              <MathText text={steps[index]?.expression ?? ""} formula />
            )}
          </h3>
          <p>
            <MathText text={steps[index]?.reason ?? ""} />
          </p>
          {insight?.steps.length ? (
            <small>
              {t(
                "示例中的数值与函数是解释性假设，须核对原文。",
                "Values and functions in examples are illustrative. Check the source.",
              )}
            </small>
          ) : null}
          <Stepper length={steps.length} index={index} change={change} />
        </section>
      )}
      <div className={styles.bar}>
        <strong>
          {edited ? edited + " *" : print(current.text)}
          {occurrence(selected) && (
            <small className={styles.occurrence}>{occurrence(selected)}</small>
          )} · {t("定义与用途", "Definition & role")}
        </strong>
        <button type="button" onClick={() => onExplore(edited || current.text, current.rect)}>
          {t("探索符号", "Explore symbol")}
        </button>
      </div>
      {edited && (
        <small>
          {t("本次手动修正，原识别为 ", "Your correction. Original label was ")}
          {current.text}
        </small>
      )}
      {meaning && <p>{meaning}</p>}
      {scaling && inputRole === 0 && (
        <p>
          {t("查询矩阵的每一行代表一次查询，与各个键比较。", "Each query row is compared with the keys.")}
        </p>
      )}
      {scaling && inputRole === 1 && (
        <p>
          {t(
            "键矩阵转置后参与内积，决定每个查询对各键的匹配分数。",
            "Transposed keys produce a matching score for each query and key.",
          )}
        </p>
      )}
      {scaling && inputRole === 2 && (
        <p>
          {t(
            "值矩阵提供要汇总的内容，权重决定各行在输出中的占比。",
            "The value matrix supplies the content. The weights mix its rows into the output.",
          )}
        </p>
      )}
      {scaling &&
        current === scaling &&
        mentions.some((e) =>
          e.text.includes("queries and keys of dimension " + current.text.replace("_", "")),
        ) && (
          <p>
            {t(
              "它是查询与键共有的维度。分母取它的平方根，对点积做缩放。",
              "Queries and keys share this dimension. Its square root scales the dot products in the denominator.",
            )}
          </p>
        )}
      {ai && (
        <p>
          {t("AI 推演", "AI interpretation")} ·{" "}
          <MathText text={[ai.meaning, ai.dimension, ai.purpose].filter(Boolean).join(" · ")} />
        </p>
      )}
      {!meaning && !mentions.length && !ai && (
        <p>
          {t(
            "附近未找到明确说明，无法核对定义或维度。",
            "No nearby text establishes a definition or dimensions.",
          )}
        </p>
      )}
      {mentions.length > 0 && (
        <>
          <small>
            {t(
              "原文中的符号与维度线索。未列出的维度不作推断。",
              "Original mentions and shape clues. Unstated dimensions remain unknown.",
            )}
          </small>
          {mentions.slice(0, advanced ? 5 : 2).map((e, i) => (
            <Evidence key={i} mark={e} onSource={onSource} />
          ))}
        </>
      )}
      {advanced && (
        <details className={styles.details}>
          <summary>{t("核对文本层与上下标", "Inspect extracted text and indices")}</summary>
          <pre>{region.text}</pre>
        </details>
      )}
    </>
  );
}
