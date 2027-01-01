// Mobile browsers may reduce only the visual viewport when a software keyboard opens.
export function watchKeyboardViewport() {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const root = document.documentElement;
  let frame = 0;
  const reset = () => {
    root.removeAttribute('data-keyboard');
    root.style.removeProperty('--keyboard-height');
    root.style.removeProperty('--keyboard-top');
  };
  const update = () => {
    const field = document.activeElement;
    const editing = field instanceof HTMLElement && field.matches('input:not([type=checkbox],[type=radio]),textarea,select,[contenteditable=true]');
    // Keep pinch zoom independent of keyboard geometry.
    const keyboard = Math.abs(viewport.scale - 1) < 0.01 && root.clientHeight - viewport.height >= 80 && (editing || root.hasAttribute('data-keyboard'));
    if (keyboard) {
      root.dataset.keyboard = '';
      root.style.setProperty('--keyboard-height', viewport.height + 'px');
      pan();
    } else reset();
    if (!editing || Math.abs(viewport.scale - 1) > 0.01) return;
    const dialog = field.closest('dialog');
    if (!keyboard && dialog) return;
    const actions = dialog ? dialog.querySelector('form>.actions,.commit') : document.querySelector('main .saveBar,.access-submit,.run-sample');
    const header = dialog ? dialog.querySelector(':scope > .row') : document.querySelector('.console-bar');
    const top = Math.max(viewport.offsetTop, header?.getBoundingClientRect().bottom ?? 0) + 6;
    const bottom = Math.min(viewport.offsetTop + viewport.height, actions?.getBoundingClientRect().top ?? Infinity) - (dialog ? 6 : 16);
    const bounds = field.getBoundingClientRect();
    const label = field.closest('label') ?? field.closest('.item')?.querySelector('label');
    const y = label?.getBoundingClientRect().top ?? bounds.top;
    const start = bounds.bottom - y <= bottom - top ? y : bounds.top;
    const delta = Math.min(0, start - top) || Math.max(0, bounds.bottom - bottom);
    if (dialog) dialog.scrollTop += delta;
    else if (delta) window.scrollBy({ top: delta, behavior: 'instant' });
  };
  const schedule = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(update);
  };
  // Panning a focused document must not keep snapping it back to the field.
  const pan = () => {
    if (root.hasAttribute('data-keyboard')) root.style.setProperty('--keyboard-top', Math.max(0, viewport.offsetTop) + 'px');
  };
  viewport.addEventListener('resize', schedule);
  viewport.addEventListener('scroll', pan);
  document.addEventListener('focusin', schedule);
  schedule();
  return () => {
    cancelAnimationFrame(frame);
    viewport.removeEventListener('resize', schedule);
    viewport.removeEventListener('scroll', pan);
    document.removeEventListener('focusin', schedule);
    reset();
  };
}
