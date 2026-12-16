// Keep the final layout in place while the selection or row catches up visually.
export function glideFrom(element: Element, offsetY: number, offsetX = 0) {
  if ((!offsetY && !offsetX) || !matchMedia("(prefers-reduced-motion: no-preference)").matches) return;
  const style = getComputedStyle(element);
  const duration = style.getPropertyValue("--reveal").trim();
  return element.animate(
    [{ transform: `translate(${offsetX}px, ${offsetY}px)` }, { transform: "none" }],
    { duration: parseFloat(duration) * (duration.endsWith("ms") ? 1 : 1000), easing: style.getPropertyValue("--ease-out") },
  );
}
