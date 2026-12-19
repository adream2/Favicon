export interface Env {
  FAVICON_CACHE?: KVNamespace;
  CACHE_TTL_SUCCESS?: string;
  CACHE_TTL_PLACEHOLDER?: string;
  UPSTREAM_TIMEOUT_MS?: string;
  MAX_HTML_BYTES?: string;
  MAX_ICON_BYTES?: string;
  DEFAULT_FAVICON_URL?: string;
}

export type IconSource =
  | 'html'
  | 'manifest'
  | 'apple-touch-icon'
  | 'well-known'
  | 'google'
  | 'duckduckgo'
  | 'yandex'
  | 'placeholder';

export interface InlineIcon {
  bytes: Uint8Array;
  contentType: string;
}

export interface IconCandidate {
  url: string;
  size: number;
  source: IconSource;
  priority: number;
  inline?: InlineIcon;
}

export interface FaviconOptions {
  domain: string;
  larger: boolean;
  size: number;
  defaultAvatar: string | null;
  throwOn404: boolean;
  format: 'image' | 'json';
  b64: boolean;
  nocache: boolean;
}

export interface ResolvedIcon {
  bytes: Uint8Array;
  contentType: string;
  source: IconSource;
  iconUrl: string;
}
