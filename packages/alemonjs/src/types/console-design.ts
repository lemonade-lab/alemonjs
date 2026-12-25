export type CanvasLayer = {
  x: number;
  y: number;
  width: number;
  height: number;
} & (
  | { type: 'text'; text: string; font?: 'sans' | 'serif' | 'mono'; size: number; color: string; bold: boolean; align: 'left' | 'center' | 'right' }
  | { type: 'box'; color: string; radius: number }
  | { type: 'image'; asset: string; radius: number; fit: 'contain' | 'cover' }
);
export type ReplyCanvas = { width: number; height: number; background: string; layers: CanvasLayer[] };
export type ReplyBlock = { type: 'text'; text: string } | { type: 'image'; image: string } | { type: 'mention' } | { type: 'canvas'; canvas: ReplyCanvas };
