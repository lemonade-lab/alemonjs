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
export type ReplyStyle = 'bold' | 'italic' | 'boldItalic' | 'block' | 'strikethrough';
export type ReplyChoice = { label: string; value: string };
export type MarkdownPart =
  | { kind: 'text' | 'raw' | 'title' | 'subtitle' | 'bold' | 'italic' | 'strike' | 'quote' | 'list' | 'code'; text: string }
  | { kind: 'sender' | 'everyone' | 'newline' | 'divider' }
  | { kind: 'mention'; userId: string }
  | { kind: 'link'; text: string; url: string }
  | ({ kind: 'image'; width?: number; height?: number } & ({ url: string } | { canvas: ReplyCanvas }))
  | { kind: 'button'; text: string; command: string };
export type ReplyBlock = { newBubble?: true } & (
  | { type: 'text'; text: string; style?: ReplyStyle }
  | { type: 'image'; image: string }
  | { type: 'mention'; userId?: string }
  | { type: 'canvas'; canvas: ReplyCanvas }
  | { type: 'markdown'; text: string; items?: never }
  | { type: 'markdown'; items: MarkdownPart[]; text?: never }
  | { type: 'link'; text: string; url: string }
  | { type: 'audio' | 'video' | 'attachment'; url: string }
  | { type: 'buttons'; rowSizes?: number[]; items: (ReplyChoice & { kind: 'command' | 'link' })[] }
  | { type: 'select'; customId: string; placeholder: string; items: ReplyChoice[] }
  | { type: 'embed'; title: string; text: string }
);
