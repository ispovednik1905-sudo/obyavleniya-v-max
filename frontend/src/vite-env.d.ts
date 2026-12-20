/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_DEMO_MODE?: string;
  readonly VITE_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare global {
  interface Window {
    WebApp?: {
      ready: () => void;
      close: () => void;
      openLink?: (url: string) => void;
      initData?: string;
      initDataUnsafe?: {
        start_param?: string;
        user?: {
          id: number;
          username?: string;
          first_name?: string;
          last_name?: string;
          photo_url?: string;
          language_code?: string;
        };
      };
    };
  }
}

export {};