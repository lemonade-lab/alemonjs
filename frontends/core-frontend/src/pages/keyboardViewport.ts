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
    if (Math.abs(viewport.scale - 1) > 0.01 || root.clientHeight - viewport.height < 80 || (!editing && !root.hasAttribute('data-keyboard'))) {
      reset();
      return;
    }
    root.dataset.keyboard = viewport.height >= 280 ? 'regular' : 'compact';
    root.style.setProperty('--keyboard-height', viewport.height + 'px');
    root.style.setProperty('--keyboard-top', Math.max(0, viewport.offsetTop) + 'px');
    if (!editing) return;
    const dialog = field.closest('dialog');
    const bounds = field.getBoundingClientRect();
    if (dialog) {
      const box = dialog.getBoundingClientRect();
      const top = box.top + 8;
      const actions = dialog.querySelector<HTMLElement>('form > .actions');
      const bottom = actions && getComputedStyle(actions).position === 'sticky' ? actions.getBoundingClientRect().top - 6 : box.bottom - 8;
      if (bounds.height <= bottom - top && (bounds.top < top || bounds.bottom > bottom)) {
        dialog.scrollTop += bounds.top - top - (bottom - top - bounds.height) / 2;
      }
    } else if (bounds.bottom > viewport.offsetTop + viewport.height - 8 || bounds.top < viewport.offsetTop) {
      field.scrollIntoView({ block: 'center', behavior: 'instant' });
    }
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
