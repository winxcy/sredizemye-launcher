/// <reference types="vite/client" />
import type { SredizemyeApi } from '../shared/types';

declare global {
  interface Window {
    sredizemye: SredizemyeApi;
  }
}

export {};
