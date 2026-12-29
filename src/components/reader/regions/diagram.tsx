import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { FlowGraph, FlowNode, RegionRect } from "@/shared/reader-regions";
import { rectStyle } from "../types";
import { relative } from "./actions";
import { inputBranches, walk } from "./trace";
import { Evidence, Stepper, useCopy, type WorkspaceProps } from "./shared";
import styles from "./regions.module.css";

function describe(node: FlowNode, advanced: boolean, t: ReturnType<typeof useCopy>) {
  if (node.meaning) return node.meaning;
  const s = node.evidence?.text ?? "";
  if (s.includes("exercise " + node.text + " comes"))
    return t(
      "把这一题作为本次输入。下一步会把它编码为向量。",
      "Start with one exercise. The next step encodes it as a vector.",
    );
  if (s.includes("key matrix") && s.includes(node.text))
    return t(
      "查找与输入相关的键，得到各位置的匹配权重。",
      "Look up the keys related to the input to obtain matching weights.",
    );
  if (s.includes("correlation weight " + node.text) || s.includes("weight vector " + node.text))
    return t(
      "这里的权重表示各位置与输入的相关程度。读取与更新时都要对照这些权重。",
      "These weights measure how each position relates to the input. Compare their role in reading and updating.",
    );
  if (s.includes("value matrix " + node.text))
    return t(
      "值矩阵保存当前状态。读取时按相关程度汇总，更新时会修改其中的值。",
      "The value matrix holds current states. Reading combines them by relevance. Updates change the stored values.",
    );
  if (s.includes("summary vector " + node.text))
    return t(
      "把前面各分支的信息合并为一个摘要向量。",
      "Combine information from earlier branches in one summary vector.",
    );
  if (/probability|predict.*correct/i.test(s))
    return advanced
      ? t(
          "这是预测量。对照原文确认它是概率、分数还是类别，不能当作已观测结果。",
          "This prediction precedes an observed outcome. Check whether the output is a probability, score or class.",
        )
      : t("先给出预测，此时还没有看到实际结果。", "A prediction is available before the actual result.");
  if (s.includes("erase vector " + node.text))
    return t(
      "擦除向量指定旧状态中需要减弱的部分。",
      "The erase vector attenuates parts of the previous state.",
    );
  if (s.includes("add vector " + node.text))
    return t("向已擦除的状态加入新的信息。", "Add new information to the partly erased state.");
  if (/weighted sum/i.test(s))
    return t(
      "权重决定各部分在汇总结果里占多少。",
      "Weights control how much each component contributes to the sum.",
    );
  if (/embedding/i.test(s))
    return t(
      "嵌入把输入编码成后续模块可以处理的向量。",
      "An embedding represents the input as a vector for later operations.",
    );
  if (s.includes("read content " + node.text))
    return t(
      "读取当前状态。沿原图继续看它怎样影响输出。",
      "Read the current state and follow how it contributes to the output.",
    );
  if (node.text === "∑")
    return t(
      "汇总沿各条输入箭头到达的量，具体组合方式请核对原式。",
      "Combine the incoming branches. Check the equation for the exact operation.",
    );
  if (node.text === "+")
    return t(
      "汇合处做加法，需同时查看其他输入分支。",
      "The sum also depends on incoming branches outside this path.",
    );
  if (node.text === "×")
    return t(
      "这里有乘法标记。乘法的具体形式以原文为准。",
      "A product is indicated. Check its precise form in the paper.",
    );
  return "";
}

export function Diagram({
  region,
  surface,
  onFocus,
  onSource,
  advanced,
  insight,
  onExplore,
}: WorkspaceProps) {
  const t = useCopy();
  const [custom, edit] = useState<FlowNode[] | null>(null);
  const [label, setLabel] = useState("");
  const [sample, setSample] = useState("");
  const [start, setStart] = useState<number>();
  const [index, change] = useState(0);
  const graph = useMemo<FlowGraph>(
    () =>
      custom
        ? { nodes: custom, edges: custom.slice(1).map((_, i) => ({ from: i, to: i + 1 })) }
        : (insight?.graph ?? region.graph ?? { nodes: [], edges: [] }),
    [custom, insight, region],
  );
  const { path, switchAt } = useMemo(() => walk(graph, start), [graph, start]);
  const id = path[index],
    node = graph.nodes[id];
  const connection = graph.edges.find((e) => e.from === path[index - 1] && e.to === id);
  useEffect(() => {
    onFocus(node?.rect, connection?.points);
  }, [node, connection, onFocus]);
  function choose(i: number) {
    if (path.includes(i)) change(path.indexOf(i));
    else {
      setStart(i);
      change(0);
    }
  }
  function reset(nodes: FlowNode[] | null) {
    edit(nodes);
    change(Math.max(0, (nodes?.length ?? 1) - 1));
    setStart(undefined);
  }
  function add(x: number, y: number) {
    if (!label.trim() || !custom || custom.length >= 32) return;
    const r = region.rect;
    const box: RegionRect = {
      x: r.x + Math.max(0, Math.min(0.86, x - 0.07)) * r.width,
      y: r.y + Math.max(0, Math.min(0.91, y - 0.045)) * r.height,
      width: r.width * 0.14,
      height: r.height * 0.09,
    };
    reset([...custom, { text: label.trim(), rect: box }]);
    setLabel("");
  }
  const before = index === switchAt ? undefined : graph.nodes[path[index - 1]];
  const evidence = index === switchAt ? graph.transition : (node?.evidence ?? connection?.evidence);
  const incoming = graph.edges.filter((e) => e.to === id).map((e) => graph.nodes[e.from].text);
  const outgoing = graph.edges.filter((e) => e.from === id).map((e) => graph.nodes[e.to].text);
  const branches = inputBranches(graph, id);
  const question =
    graph.transition && switchAt !== undefined && /question|exercise/i.test(graph.transition.text);
  const sampleText = sample || (question ? t("例题 1", "Exercise 1") : graph.nodes[path[0]]?.text);
  const [feedback, setFeedback] = useState("");
  const update = switchAt !== undefined && index >= switchAt;
  const finalUpdate =
    update && index === path.length - 1 && /update|更新/i.test(graph.transition?.text ?? "");
  const alternate = graph.edges.filter((e) => e.from === id && !path.includes(e.to));
  const formulaEvidence = graph.edges.find((e) => e.to === id && e.evidence)?.evidence;
  return (
    <>
      {surface &&
        createPortal(
          custom ? (
            <button
              type="button"
              className={styles.addMark}
              disabled={!label.trim()}
              aria-label={t("点图标注模块", "Mark a module on the image")}
              onClick={(e) => {
                const box = e.currentTarget.getBoundingClientRect();
                add((e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height);
              }}
            />
          ) : (
            graph.nodes.map((n, i) => (
              <button
                type="button"
                key={i}
                className={styles.hotspot}
                aria-label={n.text}
                title={n.text}
                aria-pressed={id === i}
                style={rectStyle(relative(n.rect, region.rect))}
                onClick={() => choose(i)}
              />
            ))
          ),
          surface,
        )}
      {node && (
        <>
          <div className={styles.bar}>
            <h3>{t("沿样本走一遍", "Follow one input")}</h3>
            <small>
              {custom
                ? t("手动路径", "Your path")
                : insight?.graph
                  ? t("AI 推演", "AI interpretation")
                  : t("按原图与原式推演", "From arrows & equations")}
            </small>
          </div>
          <label className={styles.field}>
            {t("输入样本", "Input")}
            <input
              value={sample}
              maxLength={80}
              onChange={(e) => setSample(e.target.value)}
              placeholder={sampleText}
            />
          </label>
          {switchAt !== undefined && (
            <label className={styles.field}>
              {t("后续反馈", "Later feedback")}
              <input
                maxLength={60}
                value={feedback}
                onChange={(e) => setFeedback(e.target.value)}
                placeholder={
                  question ? t("示例：答对", "Example · correct") : t("反馈样本", "Feedback sample")
                }
              />
            </label>
          )}
          <small>
            {t(
              "仅追踪样本经过的模块，不计算模型预测值。",
              "Traces the route of this sample without running model weights.",
            )}
          </small>
          <Stepper length={path.length} index={index} change={change} />
          <div className={styles.steps}>
            {path.map((p, i) => (
              <button
                type="button"
                key={i}
                aria-pressed={index === i}
                data-node={graph.nodes[p].text}
                onClick={() => change(i)}
              >
                {switchAt === i ? t("反馈后 · ", "After feedback · ") : ""}
                {i + 1} {graph.nodes[p].text}
              </button>
            ))}
          </div>
          <section className={styles.stage} aria-live="polite">
            <strong>
              {sampleText}
              {update
                ? " · " + (feedback || (question ? t("答对", "Correct") : t("反馈", "Feedback")))
                : ""}{" "}
              · {node.text}
            </strong>
            <div>
              {t("输入", "In")}　
              {index === switchAt
                ? node.text
                : node.input || incoming.join(" , ") || before?.text || sampleText}
            </div>
            {branches.length > 0 && (
              <div>
                {t("汇入的分支", "Contributing branches")}　
                {branches.map((labels) => "[" + labels + "]").join(" / ")}
              </div>
            )}
            {advanced && before && connection && (
              <div>
                {connection.points
                  ? t("原图箭头", "Printed arrow")
                  : connection.evidence
                    ? t("原式依赖", "Equation dependency")
                    : t("路径", "Path")}
                　{before.text} → {node.text}
              </div>
            )}
            <div>
              {t("输出", "Out")}　{node.output || node.text}
              {outgoing.length ? " → " + outgoing.join(" / ") : ""}
            </div>
            <p>{describe(node, advanced, t)}</p>
            {switchAt !== undefined && (
              <p>
                {index < switchAt
                  ? t("先读取并预测，尚未引入反馈。", "Read and predict before feedback.")
                  : finalUpdate
                    ? t(
                        "反馈已经进入更新分支。此处是该分支得到的新状态。",
                        "Feedback has reached the update branch. This is the resulting state.",
                      )
                    : t(
                        "收到反馈后，沿第二个输入查看更新分支。",
                        "Follow the update via the second input after feedback.",
                      )}
              </p>
            )}
            {connection?.evidence && (
              <small>
                {t(
                  "此步依赖来自原式，图上不补画连线。",
                  "The dependency is in the equation. No arrow was added.",
                )}
              </small>
            )}
            {alternate.length > 0 && (
              <div className={styles.tools}>
                {t("其他分支", "Other branches")}
                {alternate.map((edge) => (
                  <button key={edge.to} type="button" onClick={() => choose(edge.to)}>
                    → {graph.nodes[edge.to].text}
                  </button>
                ))}
              </div>
            )}
            {advanced && (
              <button type="button" onClick={() => onExplore(node.text, node.rect)}>
                {t("探索此模块", "Explore module")}
              </button>
            )}
          </section>
          {evidence ? (
            <Evidence mark={evidence} onSource={onSource} />
          ) : finalUpdate && graph.transition ? (
            <>
              <small>{t("更新阶段的原文", "Source for this update phase")}</small>
              <Evidence mark={graph.transition} onSource={onSource} />
            </>
          ) : (
            <small>
              {t(
                "此步仅能定位图中标记，未匹配到单独的说明。",
                "This step is located in the diagram. No separate source passage was matched.",
              )}
            </small>
          )}
          {advanced && formulaEvidence && formulaEvidence !== evidence && (
            <Evidence mark={formulaEvidence} onSource={onSource} />
          )}
          {switchAt !== undefined && graph.constant && (
            <div className={styles.stage}>
              <strong>{t("哪些量保持不变", "What stays fixed")}</strong>
              {/key component.{1,20}immutable/i.test(graph.constant.text) &&
                /value matrix/i.test(graph.transition!.text) && (
                  <p>
                    {t(
                      "键用于定位，作答后更新的是值矩阵。",
                      "Keys locate entries. The response updates the value matrix.",
                    )}
                  </p>
                )}
              <Evidence mark={graph.constant} onSource={onSource} />
            </div>
          )}
          {!custom && (
            <label className={styles.field}>
              {t("改起点", "Start from")}
              <select
                value={start ?? ""}
                onChange={(e) => {
                  setStart(e.target.value === "" ? undefined : Number(e.target.value));
                  change(0);
                }}
              >
                <option value="">{t("自动路径", "Automatic path")}</option>
                {graph.nodes.map((n, i) => (
                  <option key={i} value={i}>
                    {i + 1} · {n.text}
                  </option>
                ))}
              </select>
            </label>
          )}
        </>
      )}
      {!node && !custom && (
        <p className={styles.notice}>
          {t(
            "无法核对模块与箭头方向。可直接对照原图，手动标出路径，或授权视觉模型分析。",
            "No verifiable directed path. Inspect the original, mark a route, or opt into vision analysis.",
          )}
        </p>
      )}
      {!custom ? (
        <button type="button" onClick={() => reset([])}>
          {t("手动标出路径", "Trace a path manually")}
        </button>
      ) : (
        <div className={styles.stage}>
          <p>
            {t(
              "输入图中标签，再点图中位置。按箭头顺序重复，关闭后清除。",
              "Enter a printed label and click it on the image. Repeat in arrow order. Changes last until closed.",
            )}
          </p>
          <input
            aria-label={t("模块标签", "Module label")}
            value={label}
            maxLength={64}
            onChange={(e) => setLabel(e.target.value)}
          />
          <div className={styles.tools}>
            <button type="button" disabled={!custom.length} onClick={() => reset(custom.slice(0, -1))}>
              {t("撤销上一步", "Undo step")}
            </button>
            <button type="button" onClick={() => reset(null)}>
              {t("恢复识别", "Restore original")}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
