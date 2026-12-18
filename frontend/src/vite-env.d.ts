/// <reference types="vite/client" />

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
