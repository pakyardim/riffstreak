/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** `local` (default) or `server`; see src/app/api/data-mode.ts. */
  readonly VITE_DATA_MODE?: string;
  /** api-hub base URL in server mode, e.g. https://api.example.com/api. */
  readonly VITE_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
