/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_DEMO_MODE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare global {
  interface Window {
    WebApp?: {
      ready: () => void;
      close: () => void;
      initData?: string;
      initDataUnsafe?: {
        user?: {
          id: number;
          username?: string;
          first_name?: string;
          photo_url?: string;
        };
      };
    };
  }
}

export {};
