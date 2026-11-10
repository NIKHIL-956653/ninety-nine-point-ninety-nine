/** The HUD is plain DOM. This is the one helper every panel builds itself with. */

type Child = Node | string | false | undefined;

/** Creates an element: el('button', { class: 'primary', onclick }, 'Start'). Properties are set directly; `class` and `data-*` go through attributes. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Omit<HTMLElementTagNameMap[K], 'style'>> & Record<string, unknown> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (name === 'class' || name.startsWith('data-') || name.startsWith('aria-')) element.setAttribute(name, String(value));
    else Reflect.set(element, name, value);
  }
  element.append(...children.filter((child): child is Node | string => child !== false && child !== undefined));
  return element;
}

/** m:ss, for sim clocks. */
export const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/** 1,234 ms below ten seconds, 12.3 s above. */
export const formatMs = (ms: number): string => (ms >= 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms).toLocaleString('en-US')} ms`);

export const formatPercent = (share: number, digits = 2): string => `${(share * 100).toFixed(digits)}%`;
