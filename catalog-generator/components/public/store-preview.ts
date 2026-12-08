import { createContext } from "react";

/** C-6: true inside the preview of Catálogo, where the store is only looked at: no links are prefetched and nothing is kept in the browser. */
export const StorePreviewContext = createContext(false);
