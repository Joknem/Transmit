/// <reference types="vite/client" />

declare global {
  interface Window {
    transmit?: {
      version: string;
      platform: string;
    };
  }
}

export {};
