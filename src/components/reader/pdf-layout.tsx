import { Component, type ReactNode, type RefObject } from "react";
import styles from "./reader.module.css";

type Props = {
  viewport: RefObject<HTMLElement | null>;
  documentKey: string | null;
  sizes?: readonly { width: number; height: number }[];
  scale: number;
  children: ReactNode;
} & ({
  secondary?: false;
  // When an earlier resize put more sheets on screen, keep the same sheet
  // until the viewport actually moves.
  heldPage: (view: HTMLElement) => number | undefined;
  onPlaced: (view: HTMLElement, page: number, offset: number) => void;
} | {
  secondary: true;
  onPage: (page: number) => void;
});

type Anchor = { view: HTMLElement; sheet: HTMLElement; y: number; x: number | null; atEnd: boolean };

function visibleSheet(view: HTMLElement, held?: number, selector = "[data-pdf-page]") {
  const bounds = view.getBoundingClientRect();
  const sheets = view.querySelectorAll<HTMLElement>(selector);
  if (held && sheets[held - 1]) return sheets[held - 1];
  // The page placeholders are in reading order. Only measure visible sheets
  // after locating the first one, even for a very long PDF.
  let lo = 0, hi = sheets.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sheets[mid].getBoundingClientRect().bottom <= bounds.top) lo = mid + 1;
    else hi = mid;
  }
  let best: HTMLElement | undefined;
  let max = 0;
  for (let i = lo; i < sheets.length; i++) {
    const rect = sheets[i].getBoundingClientRect();
    if (rect.top >= bounds.bottom) break;
    const pixels = Math.min(rect.bottom, bounds.bottom) - Math.max(rect.top, bounds.top);
    if (pixels > max) {
      best = sheets[i];
      max = pixels;
    }
  }
  return best;
}

// Capture before React writes new placeholder dimensions. A scroll event or
// IntersectionObserver report may be a frame behind the physical viewport.
export class PdfLayout extends Component<Props, object, Anchor | null> {
  getSnapshotBeforeUpdate(prev: Props): Anchor | null {
    const { viewport, documentKey, scale, sizes } = this.props;
    if (!documentKey || documentKey !== prev.documentKey ||
        (scale === prev.scale && sizes === prev.sizes)) return null;
    const view = viewport.current;
    if (!view || !view.clientHeight) return null;
    const sheet = this.props.secondary
      ? visibleSheet(view, undefined, "[data-secondary-page]")
      : visibleSheet(view, this.props.heldPage(view));
    if (!sheet) return null;
    const rect = sheet.getBoundingClientRect();
    if (!rect.height || !rect.width) return null;
    const bounds = view.getBoundingClientRect();
    return {
      view, sheet,
      atEnd: !!this.props.secondary && view.scrollTop > 0 &&
        view.scrollHeight - view.clientHeight - view.scrollTop <= 1,
      // Keep the sign when the first line starts below the viewport edge.
      y: (bounds.top - rect.top) / rect.height,
      x: view.scrollWidth > view.clientWidth ? (bounds.left - rect.left) / rect.width : null,
    };
  }

  componentDidUpdate(_prev: Props, _state: object, anchor?: Anchor | null) {
    if (!anchor) return;
    const { view, sheet, x, y } = anchor;
    if (this.props.viewport.current !== view || !view.contains(sheet)) return;
    const bounds = view.getBoundingClientRect();
    const rect = sheet.getBoundingClientRect();
    if (!rect.height || !rect.width) return;
    view.scrollTo({
      top: anchor.atEnd ? view.scrollHeight : view.scrollTop + rect.top - bounds.top + y * rect.height,
      left: x === null ? view.scrollLeft : view.scrollLeft + rect.left - bounds.left + x * rect.width,
      behavior: "instant",
    });
    if (this.props.secondary) {
      // Scroll clamping can change the dominant page without an observer event.
      const current = visibleSheet(view, undefined, "[data-secondary-page]");
      if (current) this.props.onPage(Number(current.dataset.secondaryPage));
    } else {
      this.props.onPlaced(view, Number(sheet.dataset.pdfPage), y);
    }
  }

  render() {
    if (this.props.secondary) return this.props.children;
    return <div className={styles.pagesStack}>{this.props.children}</div>;
  }
}
