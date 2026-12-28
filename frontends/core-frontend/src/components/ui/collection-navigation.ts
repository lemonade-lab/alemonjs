// Shared keyboard order for tab lists and single-choice button groups.
export function nextIndex(key: string, index: number, length: number) {
  switch (key) {
    case 'Home':
      return 0;
    case 'End':
      return length - 1;
    case 'ArrowLeft':
    case 'ArrowUp':
      return (index + length - 1) % length;
    case 'ArrowRight':
    case 'ArrowDown':
      return (index + 1) % length;
    default:
      return undefined;
  }
}
