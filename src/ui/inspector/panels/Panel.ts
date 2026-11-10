import type { NodeView } from '../Inspector';

/** One block of knobs in the Config tab. A panel builds its DOM once and then only updates values, so clicks and drags survive the repaint. */
export interface Panel {
  readonly element: HTMLElement;
  /** Refreshes the block for this node. Returns false when it has nothing to offer here, and the tab hides it. */
  render(view: NodeView): boolean;
}

/** Sets a button's label only when it changed, so a repaint does not swallow a click in progress. */
export const label = (button: HTMLElement, text: string): void => {
  if (button.textContent !== text) button.textContent = text;
};

/** Up to one decimal, without a trailing ".0". */
export const trim = (value: number): string => String(Math.round(value * 10) / 10);
