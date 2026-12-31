import type { ActionTarget } from './actions';

export type MediaUsage = 'message' | 'markdown';
/** Exactly one source; JSON-safe across the framework transport. */
export type MediaSourceInput = (
  | { url: string; filePath?: never; data?: never }
  | { filePath: string; url?: never; data?: never }
  | { data: string; url?: never; filePath?: never }
) & { name?: string };
export type MediaImageSource = { kind: 'media-source'; type: 'image'; source: MediaSourceInput };
/** A platform resource is not a portable source. Its reference is opaque. */
export type MediaResource = {
  kind: 'media-resource';
  /** Temporary framework lease, not a promise of platform retention. */
  lifecycle?: { temporary: true; managed: true; scope: 'event' | 'operation' };
  type: 'image';
  id: string;
  owner: { platform: string; botId: string };
  usage: MediaUsage;
  reference: string;
  name?: string;
  /** Upload time from the remote inventory, in milliseconds. */
  createdAt?: number;
  target?: ActionTarget;
  expiration?: { mode: 'fixed' | 'sliding' | 'unknown'; windowSeconds?: number; expiresAt?: number };
};
export type MediaImage = MediaImageSource | MediaResource;
export type MediaResourcePage = { Items: MediaResource[]; NextCursor?: string; Total?: number };
/** Absent limits are unknown. Zero is a real limit. */
export type MediaCapability = {
  upload: boolean;
  list: boolean;
  delete: boolean;
  /** Maximum bytes per upload. */
  maxBytes?: number;
  /** Maximum number of active resources in this scope. */
  maxItems?: number;
  /** Explicitly unlimited active storage. An omitted maximum alone means unknown. */
  unlimitedItems?: boolean;
  /** Per-message limit for standalone attachments, independent of stored material quota. */
  maxAttachments?: number;
  scope?: 'bot' | 'conversation';
  /** Accepted filename extensions, without a dot. */
  formats?: string[];
  /** Usage positions that can be converted to this resource's native representation. */
  compatibleWith?: MediaUsage[];
  /** The current account and destination allow this representation. */
  available?: boolean;
  /** Public URLs can be embedded directly without material upload. */
  externalUrl?: boolean;
  /** Supported combinations with separate attachments in one message. */
  mixedAttachments?: boolean;
  /** Default validity window, in seconds. */
  expiration?: MediaResource['expiration'];
};
export type PortableMedia = 'image' | 'audio' | 'video' | 'attachment';
export type MediaCapabilities = {
  usages: Partial<Record<MediaUsage, MediaCapability>>;
  /** Omitted rules leave delivery to the legacy adapter. false forbids native pairing. */
  combinations?: Partial<
    Record<
      'text' | 'image' | 'audio' | 'video' | 'attachment' | 'markdown',
      {
        buttonGroup?: boolean;
        /** Whether a standalone attachment can retain a formatted Markdown caption. */
        markdown?: boolean;
      }
    >
  > & {
    /** Native attachments retained during conversion. Other media require HTTP(S) links. */
    portable?: { native: PortableMedia[]; markdownImageUrl?: boolean };
    maxImages?: number;
    maxParts?: number;
    /** Non-native attachments that can be represented only by a public link. */
    linkOnly?: PortableMedia[];
    httpsOnly?: PortableMedia[];
    buttonGroup?: {
      placement?: 'inline' | 'separate' | 'text' | 'markdown';
      maxRows?: number;
      maxColumns?: number;
      maxButtons?: number;
      maxImages?: number;
      callbackBytes?: number;
      links?: boolean;
      permissions?: boolean;
      textFor?: PortableMedia[];
      asText?: boolean;
    };
    select?: { asText?: boolean };
    embed?: { asText?: boolean };
  };
};
export type MediaQuota = {
  limit?: number;
  used?: number;
  remaining?: number;
  scope?: MediaCapability['scope'];
  /** Unix milliseconds. An observation, never a reservation. */
  checkedAt: number;
};
/** auto preserves content, strict rejects conversions, fallback permits loss of formatting. */
export type DeliveryStrategy = 'auto' | 'strict' | 'fallback';
export type MediaErrorCode =
  | 'MEDIA_TOO_LARGE'
  | 'MEDIA_FORMAT_UNSUPPORTED'
  | 'MEDIA_QUOTA_EXCEEDED'
  | 'MEDIA_BUSY'
  | 'MEDIA_EXPIRED'
  | 'MEDIA_TRANSFER_FAILED'
  | 'MEDIA_VERIFICATION_FAILED'
  | 'MEDIA_SCOPE_MISMATCH'
  | 'MEDIA_USAGE_UNSUPPORTED'
  | 'MESSAGE_COMBINATION_UNSUPPORTED'
  | 'MESSAGE_CONVERSION_FAILED';
export type MediaDelivery = {
  requested: MediaUsage;
  actual: MediaUsage;
  converted: boolean;
  degraded: boolean;
  /** Undefined when the adapter cannot confirm a cache hit or upload. */
  uploaded?: boolean;
  reused?: boolean;
};
export type MessageInspection = {
  /** null means that the adapter could not confirm support. */
  supported: boolean | null;
  strategy: DeliveryStrategy;
  plan: MediaDelivery;
  /** Platform material uploads before cache reuse. Ordinary message media transfers are excluded. */
  estimated: { uploads: number; quotaCost?: number };
  warnings: {
    code: MediaErrorCode | 'MEDIA_USAGE_CONVERTED' | 'MEDIA_QUOTA_CONSUMPTION' | 'MEDIA_CAPABILITY_UNKNOWN' | 'MEDIA_DEGRADED' | 'MEDIA_SEPARATE';
    message: string;
  }[];
};

export type MediaSendResult = import('../common/result').Result<import('./messaging').MessageReceipt> & {
  delivery?: MediaDelivery;
  media?: { reason?: MediaErrorCode; rejectedBeforeDelivery?: boolean; stage: 'prepare' | 'send'; resources: MediaResource[]; failure?: unknown };
};
